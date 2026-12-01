#!/usr/bin/env bash
set -euo pipefail
# Disabled unless this existing service explicitly enables document preparation.
[[ "${LEGAL_DOCUMENT_PREP_ENABLED:-false}" == true ]] || exit 0
command -v soffice >/dev/null 2>&1 && exit 0
[[ "$(uname -s)" == Linux ]] || exit 0
legal_root="$PWD/.legal-libreoffice"
mkdir -p "$legal_root/packages" "$legal_root/root" "$legal_root/lists/partial" "$legal_root/cache/archives/partial"
# Native Render images remove apt indexes. Keep refreshed indexes and package
# cache inside the project, without writing system apt state or installing as root.
cat > "$legal_root/apt.conf" <<EOF
Dir::State::lists "$legal_root/lists";
Dir::Cache "$legal_root/cache";
Dir::Etc::parts "-";
Dir::Etc::main "-";
Debug::NoLocking "true";
Acquire::Languages "none";
EOF
export APT_CONFIG="$legal_root/apt.conf"
apt-get update
cd "$legal_root/packages"
# Render native builds cannot install system packages as root. Extract official
# distro packages into this service's own build directory instead.
mapfile -t legal_packages < <(apt-cache depends --recurse --no-recommends --no-suggests --no-conflicts --no-breaks --no-replaces --no-enhances libreoffice-writer fonts-liberation | awk '/^[[:alnum:]][[:alnum:]+.-]*$/ {print $1}' | sort -u)
echo "Legal converter: ${#legal_packages[@]} official distro packages resolved"
[[ ${#legal_packages[@]} -gt 3 ]]
apt-get download "${legal_packages[@]}"
for legal_deb in ./*.deb; do dpkg-deb -x "$legal_deb" "$legal_root/root"; done
rm -f ./*.deb
cat > "$legal_root/soffice" <<EOF
#!/usr/bin/env bash
export LD_LIBRARY_PATH="$legal_root/root/usr/lib/x86_64-linux-gnu:$legal_root/root/lib/x86_64-linux-gnu:$legal_root/root/usr/lib/libreoffice/program:\${LD_LIBRARY_PATH:-}"
export FONTCONFIG_FILE="$legal_root/fonts.conf"
exec "$legal_root/root/usr/lib/libreoffice/program/soffice" "\$@"
EOF
cat > "$legal_root/fonts.conf" <<EOF
<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>$legal_root/root/usr/share/fonts</dir><dir>/usr/share/fonts</dir><cachedir>/tmp/osmi-legal-font-cache</cachedir></fontconfig>
EOF
chmod +x "$legal_root/soffice"
"$legal_root/soffice" --headless --version
