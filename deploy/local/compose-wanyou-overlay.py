import json
import pathlib
import sys


repo = pathlib.Path("/source")
overlay_folder = pathlib.Path(sys.argv[1])
source = repo / "apps/ai-gateway/internal/gateway/official_native.go"
original = source.read_text(encoding="utf-8")
transport_marker = "\t\t\tForceAttemptHTTP2:     true,"
dial_marker = "\t\t\tDialContext: func(ctx context.Context, network, address string) (net.Conn, error) {"
if original.count(transport_marker) != 1 or original.count(dial_marker) != 1:
    sys.exit("Official transport changed. Update the local allowlisted overlay before rebuilding.")

proxy = """			Proxy: func(req *http.Request) (*url.URL, error) {
				if req.URL.Scheme != "https" || (req.URL.Host != "models.example.invalid" && req.URL.Host != "models.example.invalid:443") {
					return nil, errors.New("upstream is outside the local developer allowlist")
				}
				return url.Parse("http://deos-xunxing-preview-wanyou-egress:18884")
			},"""
dial = """				if address == "deos-xunxing-preview-wanyou-egress:18884" {
					return dialer.DialContext(ctx, network, address)
				}"""
patched = overlay_folder / "official_native.go"
patched.write_text(
    original.replace(transport_marker, proxy + "\n" + transport_marker)
    .replace(dial_marker, dial_marker + "\n" + dial),
    encoding="utf-8",
)
(overlay_folder / "overlay.json").write_text(
    json.dumps({"Replace": {str(source): str(patched)}}), encoding="utf-8",
)
