#!/usr/bin/env bash
#
# Cài MarkView PDF bằng 1 lệnh, KHÔNG bị Gatekeeper chặn.
#
#   curl -fsSL https://raw.githubusercontent.com/<OWNER>/<REPO>/main/install.sh | bash
#
# Vì sao không bị chặn: khi trình duyệt tải .dmg/.app, macOS gắn cờ
# `com.apple.quarantine` -> Gatekeeper chặn app chưa notarize. Còn `curl`
# thì KHÔNG gắn cờ đó, và script còn chủ động gỡ cờ cho chắc.

set -euo pipefail

# ===== Cấu hình: sửa 2 dòng này cho khớp GitHub của bạn =====
GH_OWNER="duclqDev99"
GH_REPO="markview-pdf"
# ===========================================================

APP_NAME="MarkView PDF"
DEST="/Applications/${APP_NAME}.app"

# Chọn asset theo kiến trúc máy
ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  arm64)  ASSET="MarkView-PDF-arm64.zip" ;;   # Apple Silicon (M1/M2/M3...)
  x86_64) ASSET="MarkView-PDF-x64.zip" ;;     # Intel
  *) echo "✗ Kiến trúc không hỗ trợ: $ARCH_RAW"; exit 1 ;;
esac

URL="https://github.com/${GH_OWNER}/${GH_REPO}/releases/latest/download/${ASSET}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "→ Tải ${ASSET} ..."
if ! curl -fL# "$URL" -o "$TMP/app.zip"; then
  echo "✗ Tải thất bại. Kiểm tra lại GH_OWNER/GH_REPO và bản release có asset '${ASSET}'."
  echo "  URL: $URL"
  exit 1
fi

echo "→ Giải nén ..."
# ditto giữ nguyên symlink/chữ ký bên trong .app (unzip có thể làm hỏng)
ditto -x -k "$TMP/app.zip" "$TMP/extracted"

SRC="$(/usr/bin/find "$TMP/extracted" -maxdepth 2 -name '*.app' -print -quit)"
if [ -z "$SRC" ]; then
  echo "✗ Không tìm thấy file .app trong gói tải về."; exit 1
fi

# Thoát app nếu đang chạy để thay thế an toàn
osascript -e "quit app \"${APP_NAME}\"" 2>/dev/null || true

echo "→ Cài vào /Applications ..."
rm -rf "$DEST"
ditto "$SRC" "$DEST"

echo "→ Gỡ cờ quarantine (Gatekeeper) ..."
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true

echo "✓ Đã cài: $DEST"
open -a "$APP_NAME" 2>/dev/null || echo "  Mở app bằng: open -a \"$APP_NAME\""
