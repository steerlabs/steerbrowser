import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);
console.log('Profile timezone:', profile.timezone);

const html = `<html><head></head><body><p id="r">w</p><script>
var r = {};
r.profileTz = '${profile.timezone}';
try { r.intlTz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch(e) { r.intlTz = 'error'; }
r.tzOffset = new Date().getTimezoneOffset();
r.dateString = new Date().toString().substring(0, 60);
r.locale = Intl.DateTimeFormat().resolvedOptions().locale;
document.getElementById("r").textContent = JSON.stringify(r);
</script></body></html>`;

const result = await renderPage({
  html, url: 'https://example.com/test', profile,
  cookieJar: new CookieJar(), timeout: 5000, scriptTimeout: 3000,
});

try {
  const data = JSON.parse(result.text ?? '{}');
  console.log('Timezone check:');
  for (const [k, v] of Object.entries(data)) {
    console.log(`  ${k}: ${JSON.stringify(v)}`);
  }
  if (data.intlTz !== data.profileTz) {
    console.log('\n  TIMEZONE MISMATCH! Profile:', data.profileTz, 'Actual:', data.intlTz);
  }
} catch { console.log('Raw:', result.text); }

process.exit(0);
