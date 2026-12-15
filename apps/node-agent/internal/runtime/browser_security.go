package runtime

import (
	"fmt"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

func validateIsolatedBrowser(spec Spec) error {
	const tmpfs = "/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777"
	container := spec.Container
	if spec.AppID != "qiyao-browser-snapshot" || !strings.HasPrefix(spec.ID, "qy-browser-") ||
		!slices.Equal(spec.Command, []string{"node", "/opt/qiyao-browser/snapshot.mjs"}) ||
		container.User != "65532:65532" || !container.ReadOnlyRootfs || container.SecurityProfile != "" ||
		container.NetworkPolicy == nil || container.NetworkPolicy.Mode != "isolated" ||
		len(spec.Env) != 2 || spec.WorkDir != "" || len(container.Mounts) != 0 || spec.HealthCheck != nil ||
		!slices.Equal(container.Tmpfs, []string{tmpfs}) || spec.RestartPolicy != RestartNever || spec.MaxRestarts != 0 ||
		spec.MemoryLimitMB < 128 || spec.MemoryLimitMB > 512 || spec.CPUQuotaMillis < 1 || spec.CPUQuotaMillis > 500 {
		return fmt.Errorf("%w: browser requires its fixed temporary command, bounded resources and no host mounts", ErrInvalid)
	}
	address, err := netip.ParseAddr(spec.Env["QY_BROWSER_IP"])
	if err != nil || !address.Is4() || !address.IsGlobalUnicast() {
		return fmt.Errorf("%w: browser requires a pinned IPv4 peer", ErrInvalid)
	}
	target, err := url.Parse(spec.Env["QY_BROWSER_URL"])
	if err != nil || target.Hostname() == "" || target.User != nil || target.Fragment != "" ||
		(target.Scheme != "https" && target.Scheme != "http") ||
		len(spec.Env["QY_BROWSER_URL"]) > 2048 {
		return fmt.Errorf("%w: browser requires a bounded HTTP(S) destination", ErrInvalid)
	}
	if host, err := netip.ParseAddr(target.Hostname()); err == nil && address != host {
		return fmt.Errorf("%w: browser IP must match the literal destination", ErrInvalid)
	}
	port := 443
	if target.Scheme == "http" {
		port = 80
	}
	if explicit := target.Port(); explicit != "" {
		port, err = strconv.Atoi(explicit)
		if err != nil || port < 1 || port > 65535 {
			return fmt.Errorf("%w: browser requires a valid destination port", ErrInvalid)
		}
	}
	egress := container.NetworkPolicy.Egress
	if len(egress) != 1 || egress[0].CIDR != netip.PrefixFrom(address, 32).String() || egress[0].Protocol != "tcp" ||
		!slices.Equal(egress[0].Ports, []int{port}) {
		return fmt.Errorf("%w: browser network must allow exactly its pinned IPv4 address and TCP port", ErrInvalid)
	}
	return nil
}
