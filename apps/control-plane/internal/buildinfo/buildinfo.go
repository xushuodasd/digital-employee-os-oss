// Package buildinfo exposes version metadata injected at build time with
// -ldflags. Plain `go build`/`go run` keeps the development defaults.
package buildinfo

var (
	Version = "dev"
	Commit  = "unknown"
)
