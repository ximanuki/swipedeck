#!/usr/bin/env bash
# Builds the SWIPEDECK debug APK and copies it to android/dist/swipedeck-android.apk.
#
# Optional environment variables (never written into tracked files):
#   SWIPEDECK_DEFAULT_URL  Injected into BuildConfig.DEFAULT_SERVER_URL via -PswipedeckDefaultUrl=...
#   VERSION_NAME           Overrides versionName via -PversionName=...
#   VERSION_CODE           Overrides versionCode via -PversionCode=...
#
# JDK lookup order (when $JAVA_HOME is unset or invalid):
#   1. /usr/libexec/java_home -v 21            (macOS)
#   2. Homebrew openjdk@21                     (Apple Silicon / Intel prefixes)
#   3. `java` on $PATH
# Android SDK lookup order (when $ANDROID_HOME is unset or invalid):
#   $ANDROID_SDK_ROOT -> $HOME/Library/Android/sdk (macOS) -> $HOME/Android/Sdk (Linux)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

has_jdk() { [ -n "${1:-}" ] && [ -x "$1/bin/java" ]; }

resolve_java_home() {
  if has_jdk "${JAVA_HOME:-}"; then printf '%s\n' "$JAVA_HOME"; return 0; fi
  if [ -x /usr/libexec/java_home ]; then
    local found
    if found="$(/usr/libexec/java_home -v 21 2>/dev/null)" && has_jdk "$found"; then
      printf '%s\n' "$found"; return 0
    fi
  fi
  local candidate
  for candidate in \
    /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
    /usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home; do
    if has_jdk "$candidate"; then printf '%s\n' "$candidate"; return 0; fi
  done
  if command -v java >/dev/null 2>&1; then
    local java_bin
    java_bin="$(command -v java)"
    while [ -L "$java_bin" ]; do
      local link
      link="$(readlink "$java_bin")"
      case "$link" in /*) java_bin="$link" ;; *) java_bin="$(dirname "$java_bin")/$link" ;; esac
    done
    candidate="$(cd "$(dirname "$java_bin")/.." && pwd)"
    if has_jdk "$candidate"; then printf '%s\n' "$candidate"; return 0; fi
  fi
  return 1
}

has_sdk() { [ -n "${1:-}" ] && [ -d "$1/platforms" ]; }

resolve_android_home() {
  local candidate
  for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" \
    "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    if has_sdk "$candidate"; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}

JAVA_HOME="$(resolve_java_home)" || {
  echo "error: JDK 21 not found. Set JAVA_HOME to a JDK 21 installation." >&2; exit 1; }
ANDROID_HOME="$(resolve_android_home)" || {
  echo "error: Android SDK not found. Set ANDROID_HOME (or ANDROID_SDK_ROOT)." >&2; exit 1; }
export JAVA_HOME ANDROID_HOME
export PATH="$JAVA_HOME/bin:$PATH"
echo "==> JAVA_HOME=$JAVA_HOME"
echo "==> ANDROID_HOME=$ANDROID_HOME"

GRADLE_ARGS=()
if [ -n "${SWIPEDECK_DEFAULT_URL:-}" ]; then
  GRADLE_ARGS+=("-PswipedeckDefaultUrl=${SWIPEDECK_DEFAULT_URL}")
fi
if [ -n "${VERSION_NAME:-}" ]; then
  GRADLE_ARGS+=("-PversionName=${VERSION_NAME}")
fi
if [ -n "${VERSION_CODE:-}" ]; then
  GRADLE_ARGS+=("-PversionCode=${VERSION_CODE}")
fi

cd "$ROOT"
./gradlew :app:assembleDebug ${GRADLE_ARGS[@]+"${GRADLE_ARGS[@]}"}

mkdir -p dist
cp app/build/outputs/apk/debug/app-debug.apk dist/swipedeck-android.apk
ls -la dist/swipedeck-android.apk
