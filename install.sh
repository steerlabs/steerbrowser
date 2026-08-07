#!/bin/sh
set -eu

repository="${STEER_REPOSITORY:-steerlabs/steerbrowser}"
install_dir="${STEER_INSTALL_DIR:-${HOME:?HOME must be set}/.local/bin}"
version="${STEER_VERSION:-latest}"
install_skill="${STEER_INSTALL_SKILL:-0}"

case "${install_skill}" in
  1 | true | yes | on)
    install_skill=1
    ;;
  0 | false | no | off | "")
    install_skill=0
    ;;
  *)
    echo "steer: STEER_INSTALL_SKILL must be 1 or 0" >&2
    exit 1
    ;;
esac

case "$(uname -s):$(uname -m)" in
  Linux:x86_64 | Linux:amd64)
    artifact="steer-linux-x86_64"
    ;;
  Darwin:arm64 | Darwin:aarch64)
    artifact="steer-macos-aarch64"
    ;;
  *)
    echo "steer: unsupported platform $(uname -s) $(uname -m)" >&2
    echo "Build from source: https://github.com/${repository}#build-from-source" >&2
    exit 1
    ;;
esac

if [ "${install_skill}" -eq 1 ] && ! command -v npx >/dev/null 2>&1; then
  echo "steer: STEER_INSTALL_SKILL=1 requires npx" >&2
  echo "Install Node.js/npm, or omit STEER_INSTALL_SKILL to install only the binary." >&2
  exit 1
fi

if [ "${version}" = "latest" ]; then
  release_base="https://github.com/${repository}/releases/latest/download"
else
  case "${version}" in
    v*) ;;
    *) version="v${version}" ;;
  esac
  release_base="https://github.com/${repository}/releases/download/${version}"
fi

for command in curl awk mktemp install mkdir mv; do
  if ! command -v "${command}" >/dev/null 2>&1; then
    echo "steer: required command not found: ${command}" >&2
    exit 1
  fi
done

temporary_dir="$(mktemp -d "${TMPDIR:-/tmp}/steer-install.XXXXXX")"
trap 'rm -rf "${temporary_dir}"' EXIT HUP INT TERM

curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
  "${release_base}/${artifact}" \
  --output "${temporary_dir}/${artifact}"
curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
  "${release_base}/SHA256SUMS" \
  --output "${temporary_dir}/SHA256SUMS"

expected="$(
  awk -v name="${artifact}" '
    $2 == name && $1 ~ /^[0-9a-fA-F]{64}$/ {
      count += 1
      digest = tolower($1)
    }
    END {
      if (count == 1) print digest
    }
  ' \
    "${temporary_dir}/SHA256SUMS"
)"
if [ -z "${expected}" ]; then
  echo "steer: ${artifact} has no unique valid entry in the release checksum manifest" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "${temporary_dir}/${artifact}" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "${temporary_dir}/${artifact}" | awk '{ print $1 }')"
else
  echo "steer: sha256sum or shasum is required to verify the release" >&2
  exit 1
fi

if [ "${actual}" != "${expected}" ]; then
  echo "steer: checksum verification failed for ${artifact}" >&2
  exit 1
fi

mkdir -p "${install_dir}"
install_target="${install_dir}/.steer.install.$$"
trap 'rm -rf "${temporary_dir}"; rm -f "${install_target:-}"' EXIT HUP INT TERM
install -m 0755 "${temporary_dir}/${artifact}" "${install_target}"
mv -f "${install_target}" "${install_dir}/steer"

echo "Installed steer to ${install_dir}/steer"
case ":${PATH}:" in
  *":${install_dir}:"*) ;;
  *)
    echo "Add ${install_dir} to PATH, then run: steer --help"
    ;;
esac

if [ "${install_skill}" -eq 1 ]; then
  echo "Installing the SteerBrowser skill for detected coding agents..."
  npx --yes skills@latest add "${repository}" \
    --skill steerbrowser --global --yes
else
  echo "Optional agent skill:"
  echo "  npx skills add ${repository} --skill steerbrowser --global"
fi
