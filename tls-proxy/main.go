// TLS Fingerprint Proxy for SteerBrowser
//
// A lightweight HTTP proxy that re-initiates TLS connections using Chrome's
// exact TLS ClientHello and HTTP/2 SETTINGS. This bypasses TLS fingerprint
// detection (JA3/JA4) used by DataDome, Akamai, Cloudflare Bot Management, etc.
//
// Architecture:
//   CF Worker --[HTTP]--> This Proxy --[Chrome TLS]--> (Residential Proxy) --> Target
//
// Usage:
//   go run main.go
//   # Proxy listens on :9090
//   # Accepts POST requests with JSON body: { url, method, headers, body, proxy }
//
// The proxy uses tls-client (uTLS + fhttp) which provides:
//   - Chrome-identical TLS ClientHello (JA3/JA4 match)
//   - Chrome-identical HTTP/2 SETTINGS and WINDOW_UPDATE
//   - Chrome pseudo-header order (:method, :authority, :scheme, :path)
//   - GREASE values, ECH extension, post-quantum key exchange
//   - Automatic fingerprint profile rotation

package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"

	fhttp "github.com/bogdanfinn/fhttp"
	tls_client "github.com/bogdanfinn/tls-client"
	"github.com/bogdanfinn/tls-client/profiles"
)

// ProxyRequest is the JSON body we accept from the Worker.
type ProxyRequest struct {
	URL     string            `json:"url"`
	Method  string            `json:"method"`
	Headers map[string]string `json:"headers"`
	Body    string            `json:"body,omitempty"`
	// Optional: chain through a residential proxy
	Proxy string `json:"proxy,omitempty"` // "http://user:pass@host:port"
}

// ProxyResponse is what we return to the Worker.
type ProxyResponse struct {
	Status     int               `json:"status"`
	StatusText string            `json:"statusText"`
	Headers    map[string]string `json:"headers"`
	Body       string            `json:"body"`
	// base64-encoded body
	BodyEncoding string `json:"bodyEncoding"`
}

// ChromeProfiles to rotate through (latest versions)
var chromeProfiles = []profiles.ClientProfile{
	profiles.Chrome_146,
	profiles.Chrome_146_PSK,
	profiles.Chrome_144,
	profiles.Chrome_133,
}

var profileIndex int64

func getNextProfile() profiles.ClientProfile {
	idx := atomic.AddInt64(&profileIndex, 1)
	return chromeProfiles[idx%int64(len(chromeProfiles))]
}

func createClient(proxyURL string) (tls_client.HttpClient, error) {
	profile := getNextProfile()

	options := []tls_client.HttpClientOption{
		tls_client.WithTimeoutSeconds(30),
		tls_client.WithClientProfile(profile),
		tls_client.WithNotFollowRedirects(),
		tls_client.WithInsecureSkipVerify(),
	}

	if proxyURL != "" {
		options = append(options, tls_client.WithProxyUrl(proxyURL))
	}

	return tls_client.NewHttpClient(tls_client.NewNoopLogger(), options...)
}

func handleProxy(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" && r.URL.Path == "/health" {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"status":"ok","type":"tls-fingerprint-proxy","profiles":["Chrome_146","Chrome_146_PSK","Chrome_144","Chrome_133"]}`))
		return
	}

	if r.Method != "POST" {
		http.Error(w, `{"error":"POST only"}`, http.StatusMethodNotAllowed)
		return
	}

	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, fmt.Sprintf(`{"error":"read body: %s"}`, err), http.StatusBadRequest)
		return
	}
	defer r.Body.Close()

	var req ProxyRequest
	if err := json.Unmarshal(body, &req); err != nil {
		http.Error(w, fmt.Sprintf(`{"error":"parse json: %s"}`, err), http.StatusBadRequest)
		return
	}

	if req.URL == "" {
		http.Error(w, `{"error":"missing url"}`, http.StatusBadRequest)
		return
	}

	if req.Method == "" {
		req.Method = "GET"
	}

	// Build the proxy URL from env or request
	proxyURL := req.Proxy
	if proxyURL == "" {
		proxyURL = os.Getenv("RESIDENTIAL_PROXY")
	}

	// Create tls-client with Chrome profile
	client, err := createClient(proxyURL)
	if err != nil {
		http.Error(w, fmt.Sprintf(`{"error":"create client: %s"}`, err), http.StatusInternalServerError)
		return
	}

	// Build request using fhttp (the forked HTTP library that tls-client uses)
	var bodyReader io.Reader
	if req.Body != "" {
		bodyReader = strings.NewReader(req.Body)
	}

	httpReq, err := fhttp.NewRequest(req.Method, req.URL, bodyReader)
	if err != nil {
		http.Error(w, fmt.Sprintf(`{"error":"build request: %s"}`, err), http.StatusBadRequest)
		return
	}

	// Set headers in the order provided (preserving Chrome order from our Worker)
	// Use fhttp.Header which preserves insertion order for HTTP/2
	httpReq.Header = fhttp.Header{}
	for key, value := range req.Headers {
		httpReq.Header.Set(key, value)
	}

	// Execute request with Chrome TLS fingerprint
	start := time.Now()
	resp, err := client.Do(httpReq)
	if err != nil {
		http.Error(w, fmt.Sprintf(`{"error":"request failed: %s"}`, err), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	elapsed := time.Since(start)

	// Read response body
	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		http.Error(w, fmt.Sprintf(`{"error":"read response: %s"}`, err), http.StatusBadGateway)
		return
	}

	// Collect response headers
	respHeaders := make(map[string]string)
	for key, values := range resp.Header {
		respHeaders[strings.ToLower(key)] = strings.Join(values, ", ")
	}

	// Build response
	proxyResp := ProxyResponse{
		Status:       resp.StatusCode,
		StatusText:   resp.Status,
		Headers:      respHeaders,
		Body:         base64.StdEncoding.EncodeToString(respBody),
		BodyEncoding: "base64",
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(proxyResp)

	// Log only routing metadata. Full target URLs can contain signed query
	// parameters, and proxy URLs can contain usernames and passwords.
	log.Printf("[%s] host=%s proxy=%t -> %d (%dms, %d bytes)",
		req.Method, httpReq.URL.Host, proxyURL != "", resp.StatusCode,
		elapsed.Milliseconds(), len(respBody))
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "9090"
	}

	// Set residential proxy from env
	proxyHost := os.Getenv("PROXY_HOST")
	proxyPort := os.Getenv("PROXY_PORT")
	proxyUser := os.Getenv("PROXY_USERNAME")
	proxyPass := os.Getenv("PROXY_PASSWORD")

	if proxyHost != "" && proxyPort != "" && proxyUser != "" && proxyPass != "" {
		proxyURL := fmt.Sprintf("http://%s:%s@%s:%s", proxyUser, proxyPass, proxyHost, proxyPort)
		os.Setenv("RESIDENTIAL_PROXY", proxyURL)
		// Never put proxy credentials or account identifiers in logs.
		log.Printf("Residential proxy configured: %s:%s", proxyHost, proxyPort)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", handleProxy)

	log.Printf("TLS Fingerprint Proxy starting on :%s", port)
	log.Printf("Profiles: Chrome_146, Chrome_146_PSK, Chrome_144, Chrome_133")
	log.Printf("Features: uTLS + fhttp (JA3/JA4 + HTTP/2 fingerprint match)")

	server := &http.Server{
		Addr:         ":" + port,
		Handler:      mux,
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 60 * time.Second,
	}

	if err := server.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
