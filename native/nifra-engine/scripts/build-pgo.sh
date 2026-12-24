#!/usr/bin/env bash
# Two-stage Profile-Guided Optimization (PGO) + x86-64-v3 build for `nifra-napi` on Linux.
#
# Usage:
#   ./scripts/build-pgo.sh <workload-command>
#
# The workload runs with NIFRA_RUST_ENGINE_PATH naming the instrumented addon. The addon under
# target/ is replaced only after the whole run succeeds.
#
# Example (using a local server + wrk/oha/autocannon workload script):
#   ./scripts/build-pgo.sh "node ../../bench/pgo-workload.mjs"
#
# Environment overrides:
#   TARGET_CPU     Rust target-cpu (default: x86-64-v3 on x86_64, native otherwise)
#   PGO_DIR        Directory for profraw / merged profdata (default: a new temporary directory)
#   CARGO_PROFILE  Cargo profile (default: release)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
CARGO_PROFILE="${CARGO_PROFILE:-release}"
WORKLOAD_CMD="${1:-}"
if [[ -z "${WORKLOAD_CMD}" ]]; then
  echo "usage: $0 <workload-command>" >&2
  exit 2
fi

ARCH="$(uname -m)"
if [[ -z "${TARGET_CPU:-}" ]]; then
  if [[ "${ARCH}" == "x86_64" ]]; then
    TARGET_CPU="x86-64-v3"
  else
    TARGET_CPU="native"
  fi
fi

# Passing --target keeps RUSTFLAGS off build scripts and proc macros, whose profiles would
# otherwise pass for training data.
HOST_TRIPLE="$(rustc -vV | awk '/^host:/ { print $2 }')"
case "$(uname -s)" in
  Darwin) LIBRARY="libnifra_napi.dylib" ;;
  *) LIBRARY="libnifra_napi.so" ;;
esac
# Cargo's built-in profiles share the debug and release directories.
case "${CARGO_PROFILE}" in
  dev | test) PROFILE_DIR="debug" ;;
  bench) PROFILE_DIR="release" ;;
  *) PROFILE_DIR="${CARGO_PROFILE}" ;;
esac
# CARGO_ENCODED_RUSTFLAGS separates arguments with 0x1f, so a path with spaces stays whole.
SEP=$'\x1f'

LLVM_PROFDATA="${LLVM_PROFDATA:-}"
if [[ -z "${LLVM_PROFDATA}" ]]; then
  SYSROOT="$(rustc --print sysroot)"
  CANDIDATE="${SYSROOT}/lib/rustlib/${HOST_TRIPLE}/bin/llvm-profdata"
  if [[ -x "${CANDIDATE}" ]]; then
    LLVM_PROFDATA="${CANDIDATE}"
  elif command -v llvm-profdata >/dev/null 2>&1; then
    LLVM_PROFDATA="$(command -v llvm-profdata)"
  else
    echo "error: llvm-profdata not found. Install it with: rustup component add llvm-tools-preview" >&2
    exit 1
  fi
fi

PGO_DIR="${PGO_DIR:-$(mktemp -d)}"
mkdir -p "${PGO_DIR}"
# The build and the workload run from ENGINE_DIR, so a relative path would name another directory.
PGO_DIR="$(cd "${PGO_DIR}" && pwd)"
rm -f "${PGO_DIR}"/*.profraw "${PGO_DIR}/merged.profdata"

echo "==> [1/3] Building instrumented nifra-napi (target-cpu=${TARGET_CPU})"
(
  cd "${ENGINE_DIR}"
  CARGO_ENCODED_RUSTFLAGS="-C${SEP}target-cpu=${TARGET_CPU}${SEP}-C${SEP}profile-generate=${PGO_DIR}" \
    cargo build --locked --profile "${CARGO_PROFILE}" -p nifra-napi \
      --target "${HOST_TRIPLE}" --target-dir "${PGO_DIR}/instrumented"
)
cp "${PGO_DIR}/instrumented/${HOST_TRIPLE}/${PROFILE_DIR}/${LIBRARY}" "${PGO_DIR}/nifra_napi.node"

echo "==> [2/3] Running PGO training workload: ${WORKLOAD_CMD}"
(
  cd "${ENGINE_DIR}"
  NIFRA_RUST_ENGINE_PATH="${PGO_DIR}/nifra_napi.node" \
    LLVM_PROFILE_FILE="${PGO_DIR}/nifra-%p-%m.profraw" bash -lc "${WORKLOAD_CMD}"
)

shopt -s nullglob
PROFRAW_FILES=("${PGO_DIR}"/*.profraw)
if [[ ${#PROFRAW_FILES[@]} -eq 0 ]]; then
  echo "error: no .profraw files generated in ${PGO_DIR}" >&2
  exit 1
fi

MERGED_PROFDATA="${PGO_DIR}/merged.profdata"
echo "==> Merging ${#PROFRAW_FILES[@]} profile file(s) -> ${MERGED_PROFDATA}"
"${LLVM_PROFDATA}" merge -o "${MERGED_PROFDATA}" "${PROFRAW_FILES[@]}"

echo "==> [3/3] Building PGO-optimized nifra-napi (target-cpu=${TARGET_CPU})"
(
  cd "${ENGINE_DIR}"
  CARGO_ENCODED_RUSTFLAGS="-C${SEP}target-cpu=${TARGET_CPU}${SEP}-C${SEP}profile-use=${MERGED_PROFDATA}${SEP}-C${SEP}llvm-args=-pgo-warn-missing-function" \
    cargo build --locked --profile "${CARGO_PROFILE}" -p nifra-napi \
      --target "${HOST_TRIPLE}" --target-dir "${ENGINE_DIR}/target/pgo"
)

# Renamed into place, so a process that has the old library loaded keeps it intact.
OUT_DIR="${ENGINE_DIR}/target/${PROFILE_DIR}"
mkdir -p "${OUT_DIR}"
cp "${ENGINE_DIR}/target/pgo/${HOST_TRIPLE}/${PROFILE_DIR}/${LIBRARY}" "${OUT_DIR}/${LIBRARY}.new"
mv "${OUT_DIR}/${LIBRARY}.new" "${OUT_DIR}/${LIBRARY}"

echo "==> Done. PGO-optimized library: ${OUT_DIR}/${LIBRARY}"
