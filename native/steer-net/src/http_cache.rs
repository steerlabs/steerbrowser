//! A deliberately small, browser-context-local HTTP cache.
//!
//! The cache implements the conservative subset of RFC 9111 that is useful to
//! Steer's in-memory browser sessions: GET and HEAD responses, explicit
//! freshness and `Vary`. It never persists to disk,
//! never crosses a `SteerHttpClient` isolation boundary, never serves stale on
//! an error, and never stores partial, authenticated, redirect-chain, or
//! `Set-Cookie` responses. Those restrictions trade some hit rate for a much
//! smaller content- and privacy-correctness surface.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::mem::size_of;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use reqwest::header::{
    HeaderMap, HeaderName, AUTHORIZATION, CACHE_CONTROL, COOKIE, IF_MODIFIED_SINCE, IF_NONE_MATCH,
    PRAGMA, RANGE,
};
use reqwest::{Method, Url};

use super::{FetchCacheMode, FetchCachePartition, FetchResponse};

pub(super) const DISABLE_HTTP_CACHE_ENV: &str = "STEER_DISABLE_HTTP_CACHE";
const DEFAULT_MAX_ENTRIES: usize = 256;
const DEFAULT_MAX_BYTES: usize = 8 * 1024 * 1024;
const PROCESS_MAX_BYTES: usize = 32 * 1024 * 1024;
const MUTATION_JOURNAL_CAPACITY: usize = 512;
const MAX_DELTA_SECONDS: u64 = 2_147_483_648;
// Hash-table buckets, BTreeMap nodes, Vec capacities, allocator size classes,
// and the two CacheKey clones are all resident memory even though `len()` does
// not report them. We charge a fixed floor and then double the measured
// payload/metadata estimate below. The cap is therefore conservative rather
// than an assertion that logical body bytes equal RSS byte-for-byte.
const ENTRY_ACCOUNTING_OVERHEAD: usize = 1_024;

#[derive(Debug, Clone, Copy)]
pub(super) struct HttpCacheConfig {
    pub enabled: bool,
    pub max_entries: usize,
    pub max_bytes: usize,
}

impl Default for HttpCacheConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            max_entries: DEFAULT_MAX_ENTRIES,
            max_bytes: DEFAULT_MAX_BYTES,
        }
    }
}

impl HttpCacheConfig {
    pub(super) fn disabled() -> Self {
        Self {
            enabled: false,
            max_entries: 0,
            max_bytes: 0,
        }
    }

    pub(super) fn from_env() -> Self {
        let disabled = std::env::var(DISABLE_HTTP_CACHE_ENV)
            .ok()
            .is_some_and(|value| env_flag_is_true(&value));
        Self {
            enabled: !disabled,
            ..Self::default()
        }
    }
}

fn env_flag_is_true(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn normalized_url_fingerprint(url: &str) -> u64 {
    // FNV-1a is deterministic across processes and needs no per-entry heap
    // allocation. Cryptographic collision resistance is unnecessary here:
    // collisions only reduce hit rate by rejecting an unrelated in-flight
    // store; they cannot make a same-URL mutation compare unequal.
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in url.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

#[derive(Debug)]
pub(super) struct BrowserHttpCache {
    config: HttpCacheConfig,
    inner: Mutex<HttpCache>,
    process_budget: Arc<ProcessCacheBudget>,
}

#[derive(Debug)]
struct ProcessCacheBudget {
    max_bytes: usize,
    used_bytes: Mutex<usize>,
}

impl ProcessCacheBudget {
    fn global() -> Arc<Self> {
        static BUDGET: OnceLock<Arc<ProcessCacheBudget>> = OnceLock::new();
        Arc::clone(BUDGET.get_or_init(|| {
            Arc::new(Self {
                max_bytes: PROCESS_MAX_BYTES,
                used_bytes: Mutex::new(0),
            })
        }))
    }

    #[cfg(test)]
    fn isolated(max_bytes: usize) -> Arc<Self> {
        Arc::new(Self {
            max_bytes,
            used_bytes: Mutex::new(0),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, usize> {
        self.used_bytes
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct CacheGeneration {
    clear_epoch: u64,
    mutation_sequence: u64,
    target_url: String,
    /// Highest completed insertion visible when this network request began.
    /// It lets a successful refresh replace an older representation while
    /// preserving deterministic first-completion semantics for concurrent
    /// responses that have missing or equal `Date` fields.
    baseline_id: u64,
}

impl BrowserHttpCache {
    pub(super) fn new(config: HttpCacheConfig) -> Self {
        Self::with_process_budget(config, ProcessCacheBudget::global())
    }

    fn with_process_budget(
        config: HttpCacheConfig,
        process_budget: Arc<ProcessCacheBudget>,
    ) -> Self {
        Self {
            config,
            inner: Mutex::new(HttpCache::default()),
            process_budget,
        }
    }

    /// Make an empty cache with the same bounds. Transport pools may be shared
    /// across contexts, but cached representations and credentials never are.
    pub(super) fn isolated(&self) -> Self {
        Self::with_process_budget(self.config, Arc::clone(&self.process_budget))
    }

    /// A no-storage cache used by one-shot calls that cannot reuse entries
    /// across navigations. This avoids retaining a duplicate response body
    /// until the request-local client is dropped.
    pub(super) fn disabled() -> Self {
        Self::new(HttpCacheConfig::disabled())
    }

    pub(super) fn enabled(&self) -> bool {
        self.config.enabled && self.config.max_entries > 0 && self.config.max_bytes > 0
    }

    pub(super) fn clear(&self) {
        let mut cache = self.lock();
        let old_bytes = cache.total_bytes;
        cache.clear();
        self.reconcile_process_bytes(old_bytes, cache.total_bytes);
    }

    pub(super) fn invalidate_url(&self, url: &Url) {
        if self.enabled() {
            let mut cache = self.lock();
            let old_bytes = cache.total_bytes;
            cache.invalidate_url(url);
            self.reconcile_process_bytes(old_bytes, cache.total_bytes);
        }
    }

    pub(super) fn generation(&self, url: &Url) -> CacheGeneration {
        if !self.enabled() {
            return CacheGeneration::default();
        }
        self.lock().generation(url)
    }

    pub(super) fn lookup(&self, request: &CacheRequest, now: Instant) -> CacheLookup {
        if !self.enabled() {
            return CacheLookup::Miss;
        }
        self.lock().lookup(request, now)
    }

    #[cfg(test)]
    pub(super) fn store(
        &self,
        request: &CacheRequest,
        response: &FetchResponse,
        timing: CacheTiming,
    ) {
        if !self.enabled() {
            return;
        }
        let mut cache = self.lock();
        let mut process_used = self.process_budget.lock();
        let old_bytes = cache.total_bytes;
        let config = self.admission_config(old_bytes, *process_used);
        let baseline_id = cache.next_id;
        cache.store(request, response, timing, config, baseline_id);
        *process_used = process_used
            .saturating_sub(old_bytes)
            .saturating_add(cache.total_bytes);
    }

    pub(super) fn store_if_generation(
        &self,
        request: &CacheRequest,
        response: &FetchResponse,
        timing: CacheTiming,
        expected: CacheGeneration,
    ) {
        if !self.enabled() {
            return;
        }
        let mut cache = self.lock();
        let mut process_used = self.process_budget.lock();
        let old_bytes = cache.total_bytes;
        let config = self.admission_config(old_bytes, *process_used);
        if cache.generation_allows_store(&expected, request) {
            cache.store(request, response, timing, config, expected.baseline_id);
        } else {
            // A rejected refresh still supersedes any matching representation
            // that existed when it was dispatched. This matters when the
            // bounded mutation journal overflowed: keeping an older fresh
            // entry would let a later lookup resurrect bytes whose mutation
            // relationship is no longer knowable.
            cache.remove_matching_through(request, expected.baseline_id);
        }
        *process_used = process_used
            .saturating_sub(old_bytes)
            .saturating_add(cache.total_bytes);
    }

    fn admission_config(&self, local_bytes: usize, process_used: usize) -> HttpCacheConfig {
        let other_context_bytes = process_used.saturating_sub(local_bytes);
        HttpCacheConfig {
            max_bytes: self.config.max_bytes.min(
                self.process_budget
                    .max_bytes
                    .saturating_sub(other_context_bytes),
            ),
            ..self.config
        }
    }

    fn reconcile_process_bytes(&self, old_bytes: usize, new_bytes: usize) {
        let mut process_used = self.process_budget.lock();
        *process_used = process_used
            .saturating_sub(old_bytes)
            .saturating_add(new_bytes);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HttpCache> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[cfg(test)]
    pub(super) fn stats(&self) -> (usize, usize) {
        let cache = self.lock();
        (cache.entry_count, cache.total_bytes)
    }
}

impl Drop for BrowserHttpCache {
    fn drop(&mut self) {
        let retained_bytes = self
            .inner
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .total_bytes;
        let mut used_bytes = self.process_budget.lock();
        *used_bytes = used_bytes.saturating_sub(retained_bytes);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CacheKey {
    method: String,
    url: String,
    /// Exact-origin equivalents of Chromium's top-frame and frame-site cache
    /// partition keys. Exact origins over-partition relative to schemeful
    /// registrable sites, costing hits but never broadening trust boundaries.
    top_level_partition: String,
    frame_partition: String,
    /// Cookie state is an additional private-cache partition even if an
    /// origin forgets `Vary: Cookie`. It is intentionally exact, not hashed:
    /// collision-free content isolation matters more than a few dozen bytes.
    cookie_partition: Option<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub(super) struct CacheRequest {
    key: CacheKey,
    headers: HeaderMap,
    force_revalidation: bool,
    request_max_age: Option<Duration>,
    min_fresh: Duration,
    allow_stale: bool,
}

impl CacheRequest {
    pub(super) fn new(
        method: &Method,
        url: &Url,
        headers: &HeaderMap,
        partition: &FetchCachePartition,
        cache_mode: FetchCacheMode,
    ) -> Option<Self> {
        if !matches!(method.as_str(), "GET" | "HEAD") {
            return None;
        }

        // A caller-authored conditional request owns its 304 semantics. Range
        // caching is likewise deliberately out of scope until we can merge
        // partial representations byte-for-byte.
        if headers.contains_key(RANGE)
            || headers.contains_key(IF_NONE_MATCH)
            || headers.contains_key(IF_MODIFIED_SINCE)
            || headers.contains_key(AUTHORIZATION)
            || headers.contains_key(header_name("proxy-authorization"))
        {
            return None;
        }

        let request_control = CacheControl::parse(headers);
        if request_control.no_store {
            return None;
        }
        let pragma_no_cache = !headers.contains_key(CACHE_CONTROL)
            && header_values(headers, PRAGMA).any(|value| {
                split_quoted_commas(value)
                    .into_iter()
                    .any(|directive| directive.eq_ignore_ascii_case("no-cache"))
            });

        let mut normalized_url = url.clone();
        normalized_url.set_fragment(None);
        Some(Self {
            key: CacheKey {
                method: method.as_str().to_string(),
                url: normalized_url.to_string(),
                top_level_partition: partition.top_level_site.clone(),
                frame_partition: partition.frame_site.clone(),
                cookie_partition: canonical_request_header(headers, COOKIE),
            },
            headers: headers.clone(),
            force_revalidation: cache_mode == FetchCacheMode::NoCache
                || request_control.no_cache
                || request_control.max_age == Some(Duration::ZERO)
                || pragma_no_cache,
            request_max_age: request_control.max_age,
            min_fresh: request_control.min_fresh.unwrap_or(Duration::ZERO),
            allow_stale: matches!(
                cache_mode,
                FetchCacheMode::ForceCache | FetchCacheMode::OnlyIfCached
            ),
        })
    }
}

#[derive(Debug)]
pub(super) enum CacheLookup {
    Miss,
    Fresh(FetchResponse),
}

#[derive(Debug, Clone, Copy)]
pub(super) struct CacheTiming {
    pub response_received: SystemTime,
    pub request_duration: Duration,
    pub stored_at: Instant,
}

impl CacheTiming {
    pub(super) fn from_request(request_started_at: Instant) -> Self {
        Self {
            response_received: SystemTime::now(),
            request_duration: request_started_at.elapsed(),
            stored_at: Instant::now(),
        }
    }
}

#[derive(Debug)]
struct CacheEntry {
    id: u64,
    response: FetchResponse,
    vary_names: Vec<String>,
    vary_values: Vec<Option<Vec<u8>>>,
    stored_at: Instant,
    response_date: Option<SystemTime>,
    initial_age: Duration,
    freshness_lifetime: Duration,
    prohibits_stale: bool,
    accounted_bytes: usize,
}

#[derive(Debug)]
struct CacheLocation {
    key: CacheKey,
    /// Entry IDs are never zero, so zero is a compact `None` sentinel. Keeping
    /// these as plain `u64`s avoids the doubled size of `Option<u64>` while
    /// making LRU promotion independent of the number of cached entries.
    older: u64,
    newer: u64,
}

impl CacheEntry {
    fn matches(&self, request_headers: &HeaderMap) -> bool {
        self.vary_names
            .iter()
            .zip(&self.vary_values)
            .all(|(name, expected)| {
                HeaderName::from_bytes(name.as_bytes())
                    .ok()
                    .is_some_and(|name| {
                        canonical_request_header(request_headers, name) == *expected
                    })
            })
    }

    fn current_age(&self, now: Instant) -> Duration {
        self.initial_age
            .saturating_add(now.saturating_duration_since(self.stored_at))
    }

    fn is_fresh(&self, request: &CacheRequest, now: Instant) -> bool {
        if request.force_revalidation {
            return false;
        }
        let age = self.current_age(now);
        if let Some(max_age) = request.request_max_age {
            if age > max_age {
                return false;
            }
        }
        let ordinarily_fresh = age < self.freshness_lifetime
            && self.freshness_lifetime.saturating_sub(age) >= request.min_fresh;
        ordinarily_fresh || (request.allow_stale && !self.prohibits_stale)
    }

    fn response_for_fresh_hit(&self, now: Instant) -> FetchResponse {
        let mut response = self.response.clone();
        response.from_http_cache = true;
        response.headers.insert(
            "age".to_string(),
            vec![self.current_age(now).as_secs().to_string()],
        );
        response
    }
}

#[derive(Debug, Default)]
struct HttpCache {
    entries: HashMap<CacheKey, Vec<CacheEntry>>,
    locations: HashMap<u64, CacheLocation>,
    lru_oldest: u64,
    lru_newest: u64,
    next_id: u64,
    entry_count: usize,
    total_bytes: usize,
    clear_epoch: u64,
    mutation_sequence: u64,
    mutation_journal: VecDeque<MutationRecord>,
}

#[derive(Debug)]
struct MutationRecord {
    sequence: u64,
    /// Fixed-size deterministic fingerprint of the normalized URL. Equal URLs
    /// always compare equal; a collision can only conservatively reject an
    /// unrelated store, never miss an invalidation for the target URL.
    normalized_url_fingerprint: u64,
}

impl HttpCache {
    fn clear(&mut self) {
        let clear_epoch = self.clear_epoch.wrapping_add(1);
        // Replace the containers rather than calling `clear()`: browser-cache
        // clearing and context teardown must return retained hash/deque
        // capacity, not merely drop response bodies while pinning buckets.
        *self = Self {
            clear_epoch,
            ..Self::default()
        };
    }

    fn invalidate_url(&mut self, url: &Url) {
        let mut normalized = url.clone();
        normalized.set_fragment(None);
        let target = normalized.to_string();
        self.record_mutation(&target);
        let ids = self
            .entries
            .iter()
            .filter(|(key, _)| key.url == target)
            .flat_map(|(_, entries)| entries.iter().map(|entry| entry.id))
            .collect::<Vec<_>>();
        for id in ids {
            self.remove_id(id);
        }
    }

    fn generation(&self, url: &Url) -> CacheGeneration {
        let mut normalized = url.clone();
        normalized.set_fragment(None);
        CacheGeneration {
            clear_epoch: self.clear_epoch,
            mutation_sequence: self.mutation_sequence,
            target_url: normalized.to_string(),
            baseline_id: self.next_id,
        }
    }

    fn record_mutation(&mut self, normalized_url: &str) {
        // Sequence wrap is fantastically unlikely, but treating it as a clear
        // boundary keeps ordering unambiguous instead of accepting a token
        // from the prior sequence space.
        if self.mutation_sequence == u64::MAX {
            self.clear_epoch = self.clear_epoch.wrapping_add(1);
            self.mutation_sequence = 0;
            self.mutation_journal = VecDeque::new();
        }
        self.mutation_sequence += 1;
        self.mutation_journal.push_back(MutationRecord {
            sequence: self.mutation_sequence,
            normalized_url_fingerprint: normalized_url_fingerprint(normalized_url),
        });
        while self.mutation_journal.len() > MUTATION_JOURNAL_CAPACITY {
            self.mutation_journal.pop_front();
        }
    }

    fn generation_allows_store(&self, expected: &CacheGeneration, request: &CacheRequest) -> bool {
        if expected.clear_epoch != self.clear_epoch || expected.target_url != request.key.url {
            return false;
        }
        if expected.mutation_sequence == self.mutation_sequence {
            return true;
        }
        let Some(oldest) = self.mutation_journal.front() else {
            return false;
        };
        // If at least one post-token mutation fell out of the fixed journal,
        // its URL is unknowable. Reject globally rather than risk restoring a
        // representation invalidated by that missing record.
        if expected.mutation_sequence < oldest.sequence.saturating_sub(1) {
            return false;
        }
        let target_fingerprint = normalized_url_fingerprint(&expected.target_url);
        !self
            .mutation_journal
            .iter()
            .filter(|mutation| mutation.sequence > expected.mutation_sequence)
            .any(|mutation| mutation.normalized_url_fingerprint == target_fingerprint)
    }

    fn lookup(&mut self, request: &CacheRequest, now: Instant) -> CacheLookup {
        let Some(entries) = self.entries.get(&request.key) else {
            return CacheLookup::Miss;
        };
        let selected = entries
            .iter()
            .filter(|entry| entry.matches(&request.headers))
            // RFC 9111 section 4 selects the most recent matching response by
            // Date. The insertion id is a deterministic tie-breaker for
            // missing/equal Date fields; a stale explicit-Vary variant must
            // not outrank a newer catch-all response.
            .max_by_key(|entry| (entry.response_date, entry.id))
            .map(|entry| {
                let fresh = entry.is_fresh(request, now);
                (
                    entry.id,
                    fresh,
                    fresh.then(|| entry.response_for_fresh_hit(now)),
                )
            });
        let Some((id, fresh, response)) = selected else {
            return CacheLookup::Miss;
        };
        if fresh {
            self.touch(id);
            return CacheLookup::Fresh(response.expect("fresh lookup builds a response"));
        }
        // Keep stale bytes bounded inside the LRU. A normal/no-cache request
        // still performs an unconditional fetch in this release, but retaining
        // the old representation preserves force-cache semantics and lets a
        // failed refresh leave the cache unchanged.
        CacheLookup::Miss
    }

    fn store(
        &mut self,
        request: &CacheRequest,
        response: &FetchResponse,
        timing: CacheTiming,
        config: HttpCacheConfig,
        baseline_id: u64,
    ) {
        let response_control = CacheControl::parse_normalized(&response.headers);
        let vary_names = match parse_vary_names(&response.headers) {
            Some(names) => names,
            None => {
                self.remove_matching_through(request, baseline_id);
                return;
            }
        };

        // Redirect chains are not cached as a monolith: each hop has its own
        // freshness and invalidation semantics. Partial and cookie-mutating
        // responses are also excluded until their replay semantics can be
        // represented without ambiguity.
        let cacheable_status = matches!(response.status, 200 | 203 | 204 | 404 | 410);
        let forbidden = response_control.no_store
            || !cacheable_status
            || !response.redirects.is_empty()
            || response.headers.contains_key("set-cookie")
            || response.headers.contains_key("content-range")
            // Caller-authored conditional requests bypass this cache. A
            // response varying on a conditional field cannot create a variant
            // whose selecting key exists in an ordinary lookup.
            || vary_names
                .iter()
                .any(|name| matches!(name.as_str(), "if-none-match" | "if-modified-since"));
        if forbidden {
            self.remove_matching_through(request, baseline_id);
            return;
        }

        let freshness_lifetime = freshness_lifetime(
            &response.headers,
            response_control,
            timing.response_received,
        );
        if freshness_lifetime.is_zero() || response_control.no_cache {
            self.remove_matching_through(request, baseline_id);
            return;
        }

        let vary_values = vary_names
            .iter()
            .map(|name| {
                HeaderName::from_bytes(name.as_bytes())
                    .ok()
                    .and_then(|name| canonical_request_header(&request.headers, name))
            })
            .collect::<Vec<_>>();
        // Account directly from the borrowed wire response before cloning its
        // body. Oversized documents/scripts can be tens of MiB; cloning first
        // would double peak RSS only to immediately reject the entry. Counting
        // unsanitized response headers is conservative because storage removes
        // hop-by-hop fields, while request headers are intentionally excluded.
        let accounted_bytes =
            response_accounted_bytes(response, &request.key, &vary_names, &vary_values);
        if accounted_bytes > config.max_bytes {
            // The completed representation supersedes anything that was
            // visible when its request started even when it is too large for
            // this bounded cache. Preserve a matching representation that
            // completed concurrently after dispatch: deleting that winner
            // would turn a safe race into an avoidable miss.
            self.remove_matching_through(request, baseline_id);
            return;
        }
        let stored_response = sanitized_response_for_storage(response);
        let response_date = parse_normalized_http_date(&response.headers, "date");
        let existing_must_win = self
            .entries
            .get(&request.key)
            .into_iter()
            .flatten()
            .filter(|entry| entry.matches(&request.headers))
            .any(|entry| {
                let completed_after_dispatch = entry.id > baseline_id;
                match (entry.response_date, response_date) {
                    (Some(existing), Some(incoming)) => {
                        completed_after_dispatch && existing >= incoming
                    }
                    (Some(_), None) => completed_after_dispatch,
                    (None, Some(_)) => false,
                    (None, None) => completed_after_dispatch,
                }
            });
        if existing_must_win {
            return;
        }
        self.remove_matching(request);
        let initial_age = corrected_initial_age(
            &response.headers,
            timing.response_received,
            timing.request_duration,
        );
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let id = self.next_id;
        let entry = CacheEntry {
            id,
            response: stored_response,
            vary_names,
            vary_values,
            stored_at: timing.stored_at,
            response_date,
            initial_age,
            freshness_lifetime,
            prohibits_stale: response_control.must_revalidate,
            accounted_bytes,
        };
        self.total_bytes = self.total_bytes.saturating_add(accounted_bytes);
        self.entry_count = self.entry_count.saturating_add(1);
        self.entries
            .entry(request.key.clone())
            .or_default()
            .push(entry);
        self.insert_newest(id, request.key.clone());

        while self.entry_count > config.max_entries || self.total_bytes > config.max_bytes {
            let oldest = self.lru_oldest;
            if oldest == 0 {
                break;
            }
            self.remove_id(oldest);
        }
    }

    fn remove_matching(&mut self, request: &CacheRequest) {
        self.remove_matching_through(request, u64::MAX);
    }

    fn remove_matching_through(&mut self, request: &CacheRequest, maximum_id: u64) {
        let ids = self
            .entries
            .get(&request.key)
            .into_iter()
            .flatten()
            .filter(|entry| entry.id <= maximum_id && entry.matches(&request.headers))
            .map(|entry| entry.id)
            .collect::<Vec<_>>();
        for id in ids {
            self.remove_id(id);
        }
    }

    fn touch(&mut self, id: u64) {
        if self.lru_newest == id {
            return;
        }
        if !self.detach_from_lru(id) {
            debug_assert!(false, "cache entry {id} was missing from the LRU index");
            return;
        }

        let older = self.lru_newest;
        if older == 0 {
            self.lru_oldest = id;
        } else {
            self.locations
                .get_mut(&older)
                .expect("LRU newest entry must exist")
                .newer = id;
        }
        let location = self
            .locations
            .get_mut(&id)
            .expect("touched LRU entry must exist");
        location.older = older;
        location.newer = 0;
        self.lru_newest = id;
    }

    fn remove_id(&mut self, id: u64) {
        if !self.detach_from_lru(id) {
            return;
        }
        let key = self
            .locations
            .remove(&id)
            .expect("detached LRU entry must exist")
            .key;
        let mut remove_key = false;
        if let Some(entries) = self.entries.get_mut(&key) {
            if let Some(index) = entries.iter().position(|entry| entry.id == id) {
                let entry = entries.swap_remove(index);
                self.total_bytes = self.total_bytes.saturating_sub(entry.accounted_bytes);
                self.entry_count = self.entry_count.saturating_sub(1);
            }
            remove_key = entries.is_empty();
        }
        if remove_key {
            self.entries.remove(&key);
        }
    }

    fn insert_newest(&mut self, id: u64, key: CacheKey) {
        debug_assert_ne!(id, 0, "zero is reserved as the empty LRU link");
        debug_assert!(!self.locations.contains_key(&id));

        let older = self.lru_newest;
        let replaced = self.locations.insert(
            id,
            CacheLocation {
                key,
                older,
                newer: 0,
            },
        );
        debug_assert!(replaced.is_none());
        if older == 0 {
            debug_assert_eq!(self.lru_oldest, 0);
            self.lru_oldest = id;
        } else {
            self.locations
                .get_mut(&older)
                .expect("LRU newest entry must exist")
                .newer = id;
        }
        self.lru_newest = id;
    }

    /// Unlink `id` while leaving its location record available to either move
    /// or remove. All operations are constant-time hash lookups regardless of
    /// cache occupancy.
    fn detach_from_lru(&mut self, id: u64) -> bool {
        let Some((older, newer)) = self
            .locations
            .get(&id)
            .map(|location| (location.older, location.newer))
        else {
            return false;
        };

        if older == 0 {
            debug_assert_eq!(self.lru_oldest, id);
            self.lru_oldest = newer;
        } else {
            self.locations
                .get_mut(&older)
                .expect("LRU older neighbor must exist")
                .newer = newer;
        }
        if newer == 0 {
            debug_assert_eq!(self.lru_newest, id);
            self.lru_newest = older;
        } else {
            self.locations
                .get_mut(&newer)
                .expect("LRU newer neighbor must exist")
                .older = older;
        }
        true
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct CacheControl {
    no_store: bool,
    no_cache: bool,
    #[allow(dead_code)]
    private: bool,
    #[allow(dead_code)]
    must_revalidate: bool,
    max_age: Option<Duration>,
    min_fresh: Option<Duration>,
    #[allow(dead_code)]
    s_maxage: Option<Duration>,
}

impl CacheControl {
    fn parse(headers: &HeaderMap) -> Self {
        Self::parse_values(header_values(headers, CACHE_CONTROL))
    }

    fn parse_normalized(headers: &BTreeMap<String, Vec<String>>) -> Self {
        Self::parse_values(
            headers
                .get("cache-control")
                .into_iter()
                .flatten()
                .map(String::as_str),
        )
    }

    fn parse_values<'a>(values: impl Iterator<Item = &'a str>) -> Self {
        let mut parsed = Self::default();
        let mut max_age_seen = false;
        let mut s_maxage_seen = false;
        let mut min_fresh_seen = false;
        for value in values {
            for directive in split_quoted_commas(value) {
                let (name, parameter) = directive
                    .split_once('=')
                    .map_or((directive.trim(), None), |(name, parameter)| {
                        (name.trim(), Some(parameter.trim()))
                    });
                if name.eq_ignore_ascii_case("no-store") {
                    parsed.no_store = true;
                } else if name.eq_ignore_ascii_case("no-cache") {
                    parsed.no_cache = true;
                } else if name.eq_ignore_ascii_case("private") {
                    parsed.private = true;
                } else if name.eq_ignore_ascii_case("must-revalidate") {
                    parsed.must_revalidate = true;
                } else if name.eq_ignore_ascii_case("max-age") {
                    let value = parameter
                        .and_then(parse_delta_seconds_parameter)
                        .map(Duration::from_secs);
                    if max_age_seen && parsed.max_age != value {
                        // Conflicting/invalid freshness metadata must never make
                        // a response look fresher than the origin intended.
                        parsed.no_cache = true;
                        parsed.max_age = Some(Duration::ZERO);
                    } else {
                        parsed.max_age = value.or(Some(Duration::ZERO));
                    }
                    max_age_seen = true;
                } else if name.eq_ignore_ascii_case("s-maxage") {
                    let value = parameter
                        .and_then(parse_delta_seconds_parameter)
                        .map(Duration::from_secs);
                    if s_maxage_seen && parsed.s_maxage != value {
                        parsed.s_maxage = None;
                    } else {
                        parsed.s_maxage = value;
                    }
                    s_maxage_seen = true;
                } else if name.eq_ignore_ascii_case("min-fresh") {
                    let value = parameter
                        .and_then(parse_delta_seconds_parameter)
                        .map(Duration::from_secs);
                    if min_fresh_seen && parsed.min_fresh != value {
                        parsed.no_cache = true;
                        parsed.min_fresh = Some(Duration::MAX);
                    } else {
                        parsed.min_fresh = value.or(Some(Duration::MAX));
                    }
                    min_fresh_seen = true;
                }
            }
        }
        parsed
    }
}

fn split_quoted_commas(value: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut quoted = false;
    let mut escaped = false;
    let mut start = 0;
    for (index, character) in value.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match character {
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ',' if !quoted => {
                parts.push(value[start..index].trim());
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(value[start..].trim());
    parts
}

fn header_values(
    headers: &HeaderMap,
    name: impl reqwest::header::AsHeaderName,
) -> impl Iterator<Item = &str> {
    headers
        .get_all(name)
        .iter()
        .filter_map(|value| value.to_str().ok())
}

fn header_name(name: &'static str) -> HeaderName {
    HeaderName::from_static(name)
}

fn canonical_request_header(
    headers: &HeaderMap,
    name: impl reqwest::header::AsHeaderName,
) -> Option<Vec<u8>> {
    let values = headers
        .get_all(name)
        .iter()
        .map(|value| trim_ows(value.as_bytes()))
        .collect::<Vec<_>>();
    if values.is_empty() {
        return None;
    }
    let capacity = values
        .iter()
        .map(|value| value.len())
        .sum::<usize>()
        .saturating_add(values.len().saturating_sub(1) * 2);
    let mut combined = Vec::with_capacity(capacity);
    for (index, value) in values.iter().enumerate() {
        if index > 0 {
            combined.extend_from_slice(b", ");
        }
        combined.extend_from_slice(value);
    }
    Some(combined)
}

fn trim_ows(mut bytes: &[u8]) -> &[u8] {
    while bytes
        .first()
        .is_some_and(|byte| matches!(byte, b' ' | b'\t'))
    {
        bytes = &bytes[1..];
    }
    while bytes
        .last()
        .is_some_and(|byte| matches!(byte, b' ' | b'\t'))
    {
        bytes = &bytes[..bytes.len() - 1];
    }
    bytes
}

fn parse_vary_names(headers: &BTreeMap<String, Vec<String>>) -> Option<Vec<String>> {
    let mut names = Vec::new();
    for value in headers.get("vary").into_iter().flatten() {
        for name in value
            .split(',')
            .map(str::trim)
            .filter(|name| !name.is_empty())
        {
            if name == "*" {
                return None;
            }
            let name = name.to_ascii_lowercase();
            if HeaderName::from_bytes(name.as_bytes()).is_err() {
                return None;
            }
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names.sort();
    Some(names)
}

fn freshness_lifetime(
    headers: &BTreeMap<String, Vec<String>>,
    control: CacheControl,
    response_received: SystemTime,
) -> Duration {
    // This is a private browser cache. RFC 9111's s-maxage applies only to
    // shared caches and therefore must not override max-age here.
    if let Some(max_age) = control.max_age {
        return max_age;
    }
    let Some(expires) = parse_normalized_http_date(headers, "expires") else {
        return Duration::ZERO;
    };
    let date = parse_normalized_http_date(headers, "date").unwrap_or(response_received);
    expires.duration_since(date).unwrap_or(Duration::ZERO)
}

fn corrected_initial_age(
    headers: &BTreeMap<String, Vec<String>>,
    response_received: SystemTime,
    request_duration: Duration,
) -> Duration {
    let apparent_age = parse_normalized_http_date(headers, "date")
        .and_then(|date| response_received.duration_since(date).ok())
        .unwrap_or(Duration::ZERO);
    let age_value = parse_age(headers);
    let corrected_age_value = age_value.saturating_add(request_duration);
    apparent_age.max(corrected_age_value)
}

fn parse_normalized_http_date(
    headers: &BTreeMap<String, Vec<String>>,
    name: &str,
) -> Option<SystemTime> {
    let values = headers.get(name)?;
    if values.len() != 1 {
        return None;
    }
    httpdate::parse_http_date(values.first()?).ok()
}

fn parse_age(headers: &BTreeMap<String, Vec<String>>) -> Duration {
    headers
        .get("age")
        .and_then(|values| values.first())
        // Age is a singleton. RFC 9111 says to use its first list member if a
        // malformed intermediary supplied more than one.
        .and_then(|value| value.split(',').next())
        .map(str::trim)
        .and_then(parse_delta_seconds)
        .map(Duration::from_secs)
        // Invalid Age is ignored rather than turning a response permanently
        // stale; Date still contributes apparent_age independently.
        .unwrap_or(Duration::ZERO)
}

fn parse_delta_seconds(value: &str) -> Option<u64> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value
        .parse::<u128>()
        .ok()
        .map(|value| value.min(u128::from(MAX_DELTA_SECONDS)) as u64)
}

fn parse_delta_seconds_parameter(value: &str) -> Option<u64> {
    let value = value.trim();
    let value = if value.starts_with('"') || value.ends_with('"') {
        value.strip_prefix('"')?.strip_suffix('"')?
    } else {
        value
    };
    parse_delta_seconds(value)
}

fn sanitized_response_for_storage(response: &FetchResponse) -> FetchResponse {
    // Cache hits synthesize request metadata from the current request.
    // Retaining the original request map would only duplicate cookies and
    // high-entropy headers. Build the retained representation directly so
    // those maps/redirect vectors are never cloned just to be cleared.
    let mut stored = FetchResponse {
        url: response.url.clone(),
        status: response.status,
        from_http_cache: false,
        protocol: response.protocol.clone(),
        encoded_body_size: response.encoded_body_size,
        request_headers: BTreeMap::new(),
        headers: response.headers.clone(),
        body: response.body.clone(),
        redirects: Vec::new(),
    };
    let mut remove = vec![
        "connection".to_string(),
        "keep-alive".to_string(),
        "proxy-authenticate".to_string(),
        "proxy-authentication-info".to_string(),
        "proxy-authorization".to_string(),
        "proxy-connection".to_string(),
        "te".to_string(),
        "trailer".to_string(),
        "transfer-encoding".to_string(),
        "upgrade".to_string(),
    ];
    for value in stored.headers.get("connection").into_iter().flatten() {
        remove.extend(
            value
                .split(',')
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_ascii_lowercase),
        );
    }
    for name in remove {
        stored.headers.remove(&name);
    }
    stored
}

fn response_accounted_bytes(
    response: &FetchResponse,
    key: &CacheKey,
    vary_names: &[String],
    vary_values: &[Option<Vec<u8>>],
) -> usize {
    let mut bytes = ENTRY_ACCOUNTING_OVERHEAD
        .saturating_add(size_of::<CacheEntry>())
        .saturating_add(size_of::<CacheKey>() * 2)
        // Entry ID, location-map key, and intrusive older/newer links. The
        // extra link versus VecDeque is charged so byte/process ceilings stay
        // conservative after the O(1) LRU conversion.
        .saturating_add(size_of::<u64>() * 4)
        .saturating_add(key.method.len().saturating_mul(2))
        .saturating_add(key.url.len().saturating_mul(2))
        .saturating_add(key.top_level_partition.len().saturating_mul(2))
        .saturating_add(key.frame_partition.len().saturating_mul(2))
        .saturating_add(
            key.cookie_partition
                .as_ref()
                .map_or(0, |cookie| cookie.len().saturating_mul(2)),
        )
        .saturating_add(response.url.len())
        .saturating_add(response.body.len());
    bytes = bytes.saturating_add(normalized_headers_bytes(&response.headers));
    for name in vary_names {
        bytes = bytes
            .saturating_add(size_of::<String>())
            .saturating_add(name.capacity())
            .saturating_add(32);
    }
    bytes = bytes.saturating_add(size_of::<Option<Vec<u8>>>().saturating_mul(vary_values.len()));
    for value in vary_values.iter().flatten() {
        bytes = bytes.saturating_add(value.capacity()).saturating_add(32);
    }
    // Allocators round capacities up, hash tables retain spare buckets, and a
    // BTreeMap node is larger than its visible strings. Charging 2x keeps the
    // configured ceiling conservative even across eviction/reinsertion churn.
    bytes.saturating_mul(2)
}

fn normalized_headers_bytes(headers: &BTreeMap<String, Vec<String>>) -> usize {
    headers.iter().fold(0usize, |total, (name, values)| {
        values.iter().fold(
            total
                .saturating_add(name.len())
                .saturating_add(size_of::<String>())
                .saturating_add(64),
            |total, value| {
                total
                    .saturating_add(value.len())
                    .saturating_add(size_of::<String>())
                    .saturating_add(16)
            },
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    fn response(headers: &[(&str, &str)], body: &[u8]) -> FetchResponse {
        let mut normalized = BTreeMap::<String, Vec<String>>::new();
        for (name, value) in headers {
            normalized
                .entry(name.to_ascii_lowercase())
                .or_default()
                .push((*value).to_string());
        }
        FetchResponse {
            url: "https://example.test/data".to_string(),
            status: 200,
            from_http_cache: false,
            protocol: "h2".to_string(),
            encoded_body_size: body.len(),
            request_headers: BTreeMap::new(),
            headers: normalized,
            body: Arc::from(body),
            redirects: Vec::new(),
        }
    }

    fn request(url: &str, headers: &[(&str, &str)]) -> CacheRequest {
        let mut map = HeaderMap::new();
        for (name, value) in headers {
            map.insert(
                HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
        }
        CacheRequest::new(
            &Method::GET,
            &Url::parse(url).unwrap(),
            &map,
            &FetchCachePartition::for_top_level(url).unwrap(),
            FetchCacheMode::Default,
        )
        .unwrap()
    }

    fn timing(now: Instant, wall: SystemTime) -> CacheTiming {
        CacheTiming {
            response_received: wall,
            request_duration: Duration::ZERO,
            stored_at: now,
        }
    }

    #[test]
    fn cache_control_parser_handles_quoted_and_private_directives() {
        let parsed = CacheControl::parse_values(
            ["private=\"Set-Cookie\", no-cache=\"X-Secret\", max-age=\"60\", s-maxage=900"]
                .into_iter(),
        );
        assert!(parsed.private);
        assert!(parsed.no_cache);
        assert_eq!(parsed.max_age, Some(Duration::from_secs(60)));
        assert_eq!(parsed.s_maxage, Some(Duration::from_secs(900)));
    }

    #[test]
    fn pragma_no_cache_is_found_in_a_legacy_directive_list() {
        let request = request(
            "https://example.test/data",
            &[("pragma", "extension, no-cache")],
        );
        assert!(request.force_revalidation);
    }

    #[test]
    fn cache_kill_switch_accepts_only_explicit_truthy_values() {
        for value in ["1", "true", "YES", " on "] {
            assert!(env_flag_is_true(value), "{value:?} should disable cache");
        }
        for value in ["", "0", "false", "off", "typo"] {
            assert!(!env_flag_is_true(value), "{value:?} must not disable cache");
        }
    }

    #[test]
    fn delta_seconds_saturate_and_invalid_age_is_ignored() {
        assert_eq!(parse_delta_seconds("60"), Some(60));
        assert_eq!(
            parse_delta_seconds("999999999999999999999999999999"),
            Some(MAX_DELTA_SECONDS)
        );
        assert_eq!(parse_delta_seconds("-1"), None);
        let invalid = BTreeMap::from([("age".to_string(), vec!["invalid".to_string()])]);
        assert_eq!(parse_age(&invalid), Duration::ZERO);
        let list = BTreeMap::from([("age".to_string(), vec!["7, 99".to_string()])]);
        assert_eq!(parse_age(&list), Duration::from_secs(7));
    }

    #[test]
    fn malformed_or_signed_delta_seconds_never_create_freshness() {
        for directive in [
            "max-age=\"31536000",
            "max-age=31536000\"",
            "max-age=+31536000",
            "max-age=-1",
            "max-age=\"60\"junk",
        ] {
            let parsed = CacheControl::parse_values([directive].into_iter());
            assert_eq!(
                parsed.max_age,
                Some(Duration::ZERO),
                "malformed directive looked fresh: {directive}"
            );
        }
        assert_eq!(
            CacheControl::parse_values(["max-age=\"60\""].into_iter()).max_age,
            Some(Duration::from_secs(60))
        );
        assert_eq!(parse_delta_seconds("+60"), None);
    }

    #[test]
    fn storage_strips_hop_by_hop_and_connection_nominated_fields() {
        let stored = sanitized_response_for_storage(&response(
            &[
                ("cache-control", "max-age=600"),
                ("connection", "x-hop"),
                ("x-hop", "private-to-this-connection"),
                ("proxy-authentication-info", "secret"),
                ("x-end-to-end", "preserved"),
            ],
            b"body",
        ));
        assert!(stored.header("connection").is_none());
        assert!(stored.header("x-hop").is_none());
        assert!(stored.header("proxy-authentication-info").is_none());
        assert_eq!(stored.header("x-end-to-end"), Some("preserved"));
    }

    #[test]
    fn private_cache_ignores_s_maxage_for_freshness() {
        let headers = BTreeMap::from([(
            "cache-control".to_string(),
            vec!["s-maxage=900".to_string()],
        )]);
        let control = CacheControl::parse_normalized(&headers);
        assert_eq!(
            freshness_lifetime(&headers, control, SystemTime::now()),
            Duration::ZERO
        );
    }

    #[test]
    fn date_age_and_expires_bound_freshness() {
        let now = SystemTime::now();
        let date = now.checked_sub(Duration::from_secs(20)).unwrap();
        let expires = date.checked_add(Duration::from_secs(120)).unwrap();
        let cached_response = response(
            &[
                ("date", &httpdate::fmt_http_date(date)),
                ("expires", &httpdate::fmt_http_date(expires)),
                ("age", "80"),
            ],
            b"bytes",
        );
        let control = CacheControl::parse_normalized(&cached_response.headers);
        assert_eq!(
            freshness_lifetime(&cached_response.headers, control, now),
            Duration::from_secs(120)
        );
        assert_eq!(
            corrected_initial_age(&cached_response.headers, now, Duration::from_secs(2)),
            Duration::from_secs(82)
        );

        let date_dominant = response(
            &[
                (
                    "date",
                    &httpdate::fmt_http_date(now.checked_sub(Duration::from_secs(80)).unwrap()),
                ),
                ("age", "5"),
            ],
            b"bytes",
        );
        let date_dominant_age =
            corrected_initial_age(&date_dominant.headers, now, Duration::from_secs(10));
        // HTTP dates have one-second precision, while `now` retains its
        // fractional second. Accept that sub-second apparent-age remainder;
        // the important invariant is that the 10 s response delay is not
        // added again after the max (which would produce roughly 90 s).
        assert!(
            date_dominant_age >= Duration::from_secs(80)
                && date_dominant_age < Duration::from_secs(81),
            "response delay belongs inside corrected_age_value, not after the max: {date_dominant_age:?}"
        );
    }

    #[test]
    fn min_fresh_forces_network_fetch_before_normal_expiry() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let now = Instant::now();
        let wall = SystemTime::now();
        let ordinary = request("https://example.test/data", &[]);
        let min_fresh = request(
            "https://example.test/data",
            &[("cache-control", "min-fresh=40")],
        );
        let response = response(
            &[("cache-control", "max-age=60"), ("etag", "\"version\"")],
            b"bytes",
        );
        cache.store(&ordinary, &response, timing(now, wall));
        assert!(matches!(
            cache.lookup(&ordinary, now + Duration::from_secs(30)),
            CacheLookup::Fresh(_)
        ));
        assert!(matches!(
            cache.lookup(&min_fresh, now + Duration::from_secs(30)),
            CacheLookup::Miss
        ));
    }

    #[test]
    fn fresh_hit_generates_current_age() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let now = Instant::now();
        let request = request("https://example.test/data", &[]);
        let response = response(&[("cache-control", "max-age=60"), ("age", "5")], b"bytes");
        cache.store(&request, &response, timing(now, SystemTime::now()));
        let CacheLookup::Fresh(hit) = cache.lookup(&request, now + Duration::from_secs(7)) else {
            panic!("entry should remain fresh");
        };
        assert_eq!(hit.header("age"), Some("12"));
    }

    #[test]
    fn vary_matches_absence_distinctly_and_vary_star_bypasses() {
        let headers = BTreeMap::from([("vary".to_string(), vec!["Accept-Language".to_string()])]);
        assert_eq!(
            parse_vary_names(&headers),
            Some(vec!["accept-language".to_string()])
        );
        let star = BTreeMap::from([("vary".to_string(), vec!["accept, *".to_string()])]);
        assert_eq!(parse_vary_names(&star), None);

        let absent = request("https://example.test/data", &[]);
        let english = request("https://example.test/data", &[("accept-language", "en-US")]);
        assert_ne!(
            canonical_request_header(&absent.headers, HeaderName::from_static("accept-language")),
            canonical_request_header(&english.headers, HeaderName::from_static("accept-language"))
        );
    }

    #[test]
    fn newest_matching_date_wins_when_origin_removes_vary() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let now = Instant::now();
        let wall = SystemTime::now();
        let english = request("https://example.test/data", &[("accept-language", "en")]);
        let french = request("https://example.test/data", &[("accept-language", "fr")]);
        let old_date = wall.checked_sub(Duration::from_secs(60)).unwrap();

        cache.store(
            &english,
            &response(
                &[
                    ("cache-control", "max-age=600"),
                    ("vary", "accept-language"),
                    ("date", &httpdate::fmt_http_date(old_date)),
                ],
                b"old-english-variant",
            ),
            timing(now, wall),
        );
        cache.store(
            &french,
            &response(
                &[
                    ("cache-control", "max-age=600"),
                    ("date", &httpdate::fmt_http_date(wall)),
                ],
                b"new-catch-all",
            ),
            timing(now, wall),
        );

        let CacheLookup::Fresh(hit) = cache.lookup(&english, now) else {
            panic!("new catch-all should match");
        };
        assert_eq!(hit.body.as_ref(), b"new-catch-all");
    }

    #[test]
    fn cookie_is_an_exact_private_partition_and_authorization_bypasses() {
        let a = request("https://example.test/data", &[("cookie", "user=a")]);
        let b = request("https://example.test/data", &[("cookie", "user=b")]);
        assert_ne!(a.key, b.key);

        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer secret"));
        assert!(CacheRequest::new(
            &Method::GET,
            &Url::parse("https://example.test/data").unwrap(),
            &headers,
            &FetchCachePartition::for_top_level("https://example.test/data").unwrap(),
            FetchCacheMode::Default,
        )
        .is_none());
    }

    #[test]
    fn iframe_entries_are_partitioned_by_explicit_top_and_frame_sites() {
        let url = Url::parse("https://challenge.example.test/frame").unwrap();
        let headers = HeaderMap::new();
        let first = CacheRequest::new(
            &Method::GET,
            &url,
            &headers,
            &FetchCachePartition::from_urls(
                "https://shop.example.test/page",
                "https://challenge.example.test/frame",
            )
            .unwrap(),
            FetchCacheMode::Default,
        )
        .unwrap();
        let second = CacheRequest::new(
            &Method::GET,
            &url,
            &headers,
            &FetchCachePartition::from_urls(
                "https://news.example.test/page",
                "https://challenge.example.test/frame",
            )
            .unwrap(),
            FetchCacheMode::Default,
        )
        .unwrap();
        assert_ne!(first.key, second.key);
        assert_eq!(first.key.top_level_partition, "https://shop.example.test");
        assert_eq!(second.key.top_level_partition, "https://news.example.test");
        assert_eq!(first.key.frame_partition, "https://challenge.example.test");
    }

    #[test]
    fn bounded_lru_evicts_by_recency_and_never_exceeds_bytes_or_entries() {
        let cache = BrowserHttpCache::new(HttpCacheConfig {
            enabled: true,
            max_entries: 2,
            max_bytes: 16_384,
        });
        let now = Instant::now();
        let wall = SystemTime::now();
        let response = response(&[("cache-control", "max-age=600")], b"value");
        let a = request("https://example.test/a", &[]);
        let b = request("https://example.test/b", &[]);
        let c = request("https://example.test/c", &[]);
        cache.store(&a, &response, timing(now, wall));
        cache.store(&b, &response, timing(now, wall));
        assert!(matches!(cache.lookup(&a, now), CacheLookup::Fresh(_)));
        cache.store(&c, &response, timing(now, wall));
        assert!(matches!(cache.lookup(&a, now), CacheLookup::Fresh(_)));
        assert!(matches!(cache.lookup(&b, now), CacheLookup::Miss));
        assert!(matches!(cache.lookup(&c, now), CacheLookup::Fresh(_)));
        let (entries, bytes) = cache.stats();
        assert_eq!(entries, 2);
        assert!(bytes <= 16_384);
    }

    #[test]
    fn hot_lru_promotions_across_240_entries_match_reference_order() {
        const ENTRY_LIMIT: usize = 240;
        const HOT_LOOKUPS: usize = 25_000;

        let config = HttpCacheConfig {
            enabled: true,
            max_entries: ENTRY_LIMIT,
            max_bytes: 16 * 1024 * 1024,
        };
        let now = Instant::now();
        let wall = SystemTime::now();
        let cached_response = response(&[("cache-control", "max-age=600")], b"hot");
        let requests = (0..=ENTRY_LIMIT)
            .map(|index| request(&format!("https://example.test/hot/{index}"), &[]))
            .collect::<Vec<_>>();
        let mut cache = HttpCache::default();
        let mut expected = VecDeque::with_capacity(ENTRY_LIMIT + 1);

        for (index, request) in requests.iter().take(ENTRY_LIMIT).enumerate() {
            cache.store(request, &cached_response, timing(now, wall), config, 0);
            expected.push_back((index + 1) as u64);
        }

        // 97 is coprime to 240, so each run through the sequence promotes
        // every entry from a different LRU position. This exercises hot-hit
        // movement at realistic cache occupancy without a timing assertion.
        for step in 0..HOT_LOOKUPS {
            let index = (step * 97 + 17) % ENTRY_LIMIT;
            let touched_id = (index + 1) as u64;
            assert!(matches!(
                cache.lookup(&requests[index], now),
                CacheLookup::Fresh(_)
            ));
            let old_position = expected
                .iter()
                .position(|candidate| *candidate == touched_id)
                .expect("reference LRU contains every live entry");
            expected.remove(old_position);
            expected.push_back(touched_id);
        }

        let lru_order = |cache: &HttpCache| {
            let mut order = Vec::with_capacity(cache.locations.len());
            let mut older = 0;
            let mut current = cache.lru_oldest;
            while current != 0 {
                assert!(
                    order.len() < cache.locations.len(),
                    "intrusive LRU contains a cycle"
                );
                order.push(current);
                let location = cache
                    .locations
                    .get(&current)
                    .expect("every LRU ID has a location");
                assert_eq!(location.older, older, "back-link must match traversal");
                older = current;
                current = location.newer;
            }
            assert_eq!(older, cache.lru_newest);
            assert_eq!(order.len(), cache.locations.len());
            order
        };

        assert_eq!(
            lru_order(&cache),
            expected.iter().copied().collect::<Vec<_>>()
        );

        let evicted_id = expected.pop_front().expect("reference LRU is non-empty");
        let insertion_baseline = cache.next_id;
        cache.store(
            &requests[ENTRY_LIMIT],
            &cached_response,
            timing(now, wall),
            config,
            insertion_baseline,
        );
        expected.push_back((ENTRY_LIMIT + 1) as u64);

        assert_eq!(cache.entry_count, ENTRY_LIMIT);
        assert_eq!(cache.locations.len(), ENTRY_LIMIT);
        assert!(cache.total_bytes <= config.max_bytes);
        assert!(!cache.locations.contains_key(&evicted_id));
        assert_eq!(
            lru_order(&cache),
            expected.iter().copied().collect::<Vec<_>>()
        );
        assert!(matches!(
            cache.lookup(&requests[evicted_id as usize - 1], now),
            CacheLookup::Miss
        ));
    }

    #[test]
    fn process_budget_bounds_isolated_contexts_without_sharing_entries() {
        let budget = ProcessCacheBudget::isolated(20 * 1024);
        let config = HttpCacheConfig {
            enabled: true,
            max_entries: 16,
            max_bytes: 16 * 1024,
        };
        let caches = (0..6)
            .map(|_| BrowserHttpCache::with_process_budget(config, Arc::clone(&budget)))
            .collect::<Vec<_>>();
        let now = Instant::now();
        let wall = SystemTime::now();

        for (index, cache) in caches.iter().enumerate() {
            let own_request = request(&format!("https://context-{index}.test/data"), &[]);
            cache.store(
                &own_request,
                &response(
                    &[("cache-control", "max-age=600")],
                    &vec![index as u8; 2 * 1024],
                ),
                timing(now, wall),
            );
        }

        let retained_bytes = caches.iter().map(|cache| cache.stats().1).sum::<usize>();
        assert!(retained_bytes > 0);
        assert!(retained_bytes <= budget.max_bytes);
        assert_eq!(*budget.lock(), retained_bytes);

        // A representation belongs only to the context that fetched it even
        // though all contexts participate in the same process memory budget.
        let first_request = request("https://context-0.test/data", &[]);
        assert!(matches!(
            caches[0].lookup(&first_request, now),
            CacheLookup::Fresh(_)
        ));
        assert!(matches!(
            caches[1].lookup(&first_request, now),
            CacheLookup::Miss
        ));

        caches[0].clear();
        let after_clear = caches.iter().map(|cache| cache.stats().1).sum::<usize>();
        assert_eq!(*budget.lock(), after_clear);
        drop(caches);
        assert_eq!(*budget.lock(), 0);
    }

    #[test]
    fn disabled_cache_is_storage_and_lookup_parity_noop() {
        let cache = BrowserHttpCache::new(HttpCacheConfig {
            enabled: false,
            ..HttpCacheConfig::default()
        });
        let now = Instant::now();
        let request = request("https://example.test/data", &[]);
        let response = response(&[("cache-control", "max-age=600")], b"value");
        cache.store(&request, &response, timing(now, SystemTime::now()));
        assert!(matches!(cache.lookup(&request, now), CacheLookup::Miss));
        assert_eq!(cache.stats(), (0, 0));
    }

    #[test]
    fn concurrent_missing_or_equal_dates_keep_first_completion() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let url = Url::parse("https://example.test/data").unwrap();
        let target_request = request(url.as_str(), &[]);
        let now = Instant::now();
        let wall = SystemTime::now();

        let first_token = cache.generation(&url);
        let delayed_token = cache.generation(&url);
        cache.store_if_generation(
            &target_request,
            &response(&[("cache-control", "max-age=600")], b"first-no-date"),
            timing(now, wall),
            first_token,
        );
        cache.store_if_generation(
            &target_request,
            &response(&[("cache-control", "max-age=600")], b"delayed-no-date"),
            timing(now, wall),
            delayed_token,
        );
        let CacheLookup::Fresh(hit) = cache.lookup(&target_request, now) else {
            panic!("first completion should be retained");
        };
        assert_eq!(hit.body.as_ref(), b"first-no-date");

        cache.clear();
        let date = httpdate::fmt_http_date(wall);
        let first_token = cache.generation(&url);
        let delayed_token = cache.generation(&url);
        cache.store_if_generation(
            &target_request,
            &response(
                &[("cache-control", "max-age=600"), ("date", &date)],
                b"first-equal-date",
            ),
            timing(now, wall),
            first_token,
        );
        cache.store_if_generation(
            &target_request,
            &response(
                &[("cache-control", "max-age=600"), ("date", &date)],
                b"delayed-equal-date",
            ),
            timing(now, wall),
            delayed_token,
        );
        let CacheLookup::Fresh(hit) = cache.lookup(&target_request, now) else {
            panic!("equal-Date first completion should be retained");
        };
        assert_eq!(hit.body.as_ref(), b"first-equal-date");
    }

    #[test]
    fn concurrent_explicit_date_keeps_the_newest_representation() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let url = Url::parse("https://example.test/data").unwrap();
        let target_request = request(url.as_str(), &[]);
        let now = Instant::now();
        let wall = SystemTime::now();
        let old = httpdate::fmt_http_date(wall.checked_sub(Duration::from_secs(60)).unwrap());
        let new = httpdate::fmt_http_date(wall);
        let newer_token = cache.generation(&url);
        let delayed_older_token = cache.generation(&url);

        cache.store_if_generation(
            &target_request,
            &response(
                &[("cache-control", "max-age=600"), ("date", &new)],
                b"newer",
            ),
            timing(now, wall),
            newer_token,
        );
        cache.store_if_generation(
            &target_request,
            &response(
                &[("cache-control", "max-age=600"), ("date", &old)],
                b"older-delayed",
            ),
            timing(now, wall),
            delayed_older_token,
        );
        let CacheLookup::Fresh(hit) = cache.lookup(&target_request, now) else {
            panic!("newest Date should be retained");
        };
        assert_eq!(hit.body.as_ref(), b"newer");
    }

    #[test]
    fn unrelated_mutation_does_not_reject_an_in_flight_store() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let target_url = Url::parse("https://example.test/content").unwrap();
        let telemetry_url = Url::parse("https://example.test/telemetry").unwrap();
        let request = request(target_url.as_str(), &[]);
        let token = cache.generation(&target_url);

        cache.invalidate_url(&telemetry_url);
        cache.store_if_generation(
            &request,
            &response(&[("cache-control", "max-age=600")], b"content"),
            timing(Instant::now(), SystemTime::now()),
            token,
        );

        assert!(matches!(
            cache.lookup(&request, Instant::now()),
            CacheLookup::Fresh(_)
        ));
    }

    #[test]
    fn same_url_mutation_rejects_an_in_flight_store() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let target_url = Url::parse("https://example.test/content").unwrap();
        let request = request(target_url.as_str(), &[]);
        let token = cache.generation(&target_url);

        cache.invalidate_url(&target_url);
        cache.store_if_generation(
            &request,
            &response(&[("cache-control", "max-age=600")], b"stale"),
            timing(Instant::now(), SystemTime::now()),
            token,
        );

        assert!(matches!(
            cache.lookup(&request, Instant::now()),
            CacheLookup::Miss
        ));
    }

    #[test]
    fn mutation_journal_overflow_and_clear_conservatively_reject_old_tokens() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let target_url = Url::parse("https://example.test/content").unwrap();
        let request = request(target_url.as_str(), &[]);
        let overflow_token = cache.generation(&target_url);
        for index in 0..=MUTATION_JOURNAL_CAPACITY {
            cache.invalidate_url(
                &Url::parse(&format!("https://example.test/telemetry/{index}")).unwrap(),
            );
        }
        cache.store_if_generation(
            &request,
            &response(&[("cache-control", "max-age=600")], b"unknown-race"),
            timing(Instant::now(), SystemTime::now()),
            overflow_token,
        );
        assert!(matches!(
            cache.lookup(&request, Instant::now()),
            CacheLookup::Miss
        ));

        let clear_token = cache.generation(&target_url);
        cache.clear();
        cache.store_if_generation(
            &request,
            &response(&[("cache-control", "max-age=600")], b"pre-clear"),
            timing(Instant::now(), SystemTime::now()),
            clear_token,
        );
        assert!(matches!(
            cache.lookup(&request, Instant::now()),
            CacheLookup::Miss
        ));
    }

    #[test]
    fn rejected_refresh_after_journal_overflow_retires_pre_dispatch_entry() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let target_url = Url::parse("https://example.test/content").unwrap();
        let request = request(target_url.as_str(), &[]);
        let now = Instant::now();

        cache.store(
            &request,
            &response(&[("cache-control", "max-age=600")], b"version-1"),
            timing(now, SystemTime::now()),
        );
        let refresh_token = cache.generation(&target_url);
        for index in 0..=MUTATION_JOURNAL_CAPACITY {
            cache.invalidate_url(
                &Url::parse(&format!("https://example.test/unrelated/{index}")).unwrap(),
            );
        }
        cache.store_if_generation(
            &request,
            &response(&[("cache-control", "max-age=600")], b"version-2"),
            timing(Instant::now(), SystemTime::now()),
            refresh_token,
        );

        assert!(matches!(
            cache.lookup(&request, Instant::now()),
            CacheLookup::Miss
        ));
    }

    #[test]
    fn sequential_refresh_replaces_an_entry_when_the_origin_clock_moves_backwards() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let request = request("https://example.test/data", &[]);
        let now = Instant::now();
        let wall = SystemTime::now();
        let newer_date = httpdate::fmt_http_date(wall);
        let regressed_date =
            httpdate::fmt_http_date(wall.checked_sub(Duration::from_secs(60)).unwrap());

        cache.store(
            &request,
            &response(
                &[("cache-control", "max-age=600"), ("date", &newer_date)],
                b"old-representation",
            ),
            timing(now, wall),
        );
        cache.store(
            &request,
            &response(
                &[("cache-control", "max-age=600"), ("date", &regressed_date)],
                b"completed-refresh",
            ),
            timing(now, wall),
        );

        let CacheLookup::Fresh(hit) = cache.lookup(&request, now) else {
            panic!("the successful sequential refresh should be retained");
        };
        assert_eq!(hit.body.as_ref(), b"completed-refresh");
    }

    #[test]
    fn oversized_refresh_cannot_resurrect_an_older_cached_representation() {
        let config = HttpCacheConfig {
            enabled: true,
            max_entries: 16,
            max_bytes: 4 * 1024,
        };
        let request = request("https://example.test/data", &[]);
        let now = Instant::now();
        let wall = SystemTime::now();
        let headers = [("cache-control", "max-age=600")];

        let mut sequential = HttpCache::default();
        sequential.store(
            &request,
            &response(&headers, b"small-v1"),
            timing(now, wall),
            config,
            0,
        );
        let dispatch_baseline = sequential.next_id;
        sequential.store(
            &request,
            &response(&headers, &vec![b'2'; 8 * 1024]),
            timing(now, wall),
            config,
            dispatch_baseline,
        );
        assert!(
            matches!(sequential.lookup(&request, now), CacheLookup::Miss),
            "a successful oversized V2 refresh must invalidate cacheable V1"
        );

        let mut raced = HttpCache::default();
        raced.store(
            &request,
            &response(&headers, b"small-v1"),
            timing(now, wall),
            config,
            0,
        );
        let dispatch_baseline = raced.next_id;
        raced.store(
            &request,
            &response(&headers, b"concurrent-v3"),
            timing(now, wall),
            config,
            dispatch_baseline,
        );
        raced.store(
            &request,
            &response(&headers, &vec![b'2'; 8 * 1024]),
            timing(now, wall),
            config,
            dispatch_baseline,
        );
        let CacheLookup::Fresh(hit) = raced.lookup(&request, now) else {
            panic!("an oversized older response must preserve a post-dispatch winner");
        };
        assert_eq!(hit.body.as_ref(), b"concurrent-v3");
    }

    #[test]
    fn mutation_and_clear_generations_reject_in_flight_stores_and_release_capacity() {
        let cache = BrowserHttpCache::new(HttpCacheConfig::default());
        let url = Url::parse("https://example.test/data").unwrap();
        let target_request = request(url.as_str(), &[]);
        let now = Instant::now();
        let response = response(&[("cache-control", "max-age=600")], b"stale");

        let mutation_token = cache.generation(&url);
        cache.invalidate_url(&url);
        cache.store_if_generation(
            &target_request,
            &response,
            timing(now, SystemTime::now()),
            mutation_token,
        );
        assert!(matches!(
            cache.lookup(&target_request, now),
            CacheLookup::Miss
        ));

        for index in 0..64 {
            let item_url = format!("https://example.test/{index}");
            let item_request = request(&item_url, &[]);
            cache.store(&item_request, &response, timing(now, SystemTime::now()));
        }
        {
            let inner = cache.lock();
            assert!(inner.entries.capacity() > 0);
            assert!(inner.locations.capacity() > 0);
            assert_ne!(inner.lru_oldest, 0);
            assert_ne!(inner.lru_newest, 0);
        }
        let clear_token = cache.generation(&url);
        cache.clear();
        cache.store_if_generation(
            &target_request,
            &response,
            timing(now, SystemTime::now()),
            clear_token,
        );
        let inner = cache.lock();
        assert_eq!(inner.entry_count, 0);
        assert_eq!(inner.total_bytes, 0);
        assert_eq!(inner.entries.capacity(), 0);
        assert_eq!(inner.locations.capacity(), 0);
        assert_eq!(inner.lru_oldest, 0);
        assert_eq!(inner.lru_newest, 0);
        assert_eq!(inner.mutation_journal.capacity(), 0);
    }

    #[test]
    fn vary_metadata_is_charged_against_the_byte_ceiling() {
        let mut headers = HeaderMap::new();
        let mut vary_names = Vec::new();
        for index in 0..48 {
            let name = format!("x-variant-{index}");
            headers.insert(
                HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(&"v".repeat(128)).unwrap(),
            );
            vary_names.push(name);
        }
        let request = CacheRequest::new(
            &Method::GET,
            &Url::parse("https://example.test/data").unwrap(),
            &headers,
            &FetchCachePartition::for_top_level("https://example.test/data").unwrap(),
            FetchCacheMode::Default,
        )
        .unwrap();
        let vary = vary_names.join(", ");
        let response = response(
            &[("cache-control", "max-age=600"), ("vary", &vary)],
            b"tiny-body",
        );
        let cache = BrowserHttpCache::new(HttpCacheConfig {
            enabled: true,
            max_entries: 8,
            max_bytes: 4 * 1024,
        });
        cache.store(
            &request,
            &response,
            timing(Instant::now(), SystemTime::now()),
        );
        assert_eq!(cache.stats(), (0, 0));
    }
}
