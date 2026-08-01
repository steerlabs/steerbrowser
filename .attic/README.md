# Attic — preserved-but-deprecated artifacts

Files that the codebase no longer wires up but keeps around for reference
during the native-only migration.

## `wrangler.jsonc.bak`

The Cloudflare Workers deployment config from when the TS edge runtime
was the primary serving target. Steer is migrating to a native-Rust-only
architecture (`native/steer-server`) — Workers compatibility is no longer
a constraint, so the wrangler config is parked here in case any historical
behavior needs to be recovered (DurableObject migration tags, Workers
compatibility flags, etc.).

The TS runtime in `src/` is being phased out. See repository commit history
for the migration plan.
