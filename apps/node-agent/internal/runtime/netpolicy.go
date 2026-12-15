package runtime

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

const (
	defaultWorkspaceNetworkBase = "10.89.0.0/16"
	defaultCNIConfDir           = "/etc/cni/net.d"
	defaultCNIIPAMDir           = "/var/lib/cni/networks"
	networkStateVersion         = 1
	workspaceNetworkPrefix      = "deos-ws-"
	workspaceBridgePrefix       = "deosws"
	workspaceChainPrefix        = "DW-"
)

// NetworkAllocation is the stable per-workload network assignment. It is
// persisted so a stopped or restarted workspace keeps the same subnet.
type NetworkAllocation struct {
	WorkloadID string `json:"workloadId"`
	Key        string `json:"key"`
	Network    string `json:"network"`
	Bridge     string `json:"bridge"`
	Subnet     string `json:"subnet"`
	Gateway    string `json:"gateway"`
	Uplink     string `json:"uplink,omitempty"`
}

// NetworkManager owns isolated workspace networks and their host firewall.
type NetworkManager interface {
	Ensure(ctx context.Context, workloadID string, policy NetworkPolicy) (NetworkAllocation, bool, error)
	Release(ctx context.Context, workloadID string) error
	Reconcile(ctx context.Context, live map[string]struct{}) error
}

// Commander runs host networking commands. Tests inject a recorder.
type Commander interface {
	Run(ctx context.Context, name string, args ...string) ([]byte, error)
}

type execCommander struct{}

func (execCommander) Run(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).CombinedOutput()
}

type networkAllocator struct {
	mu          sync.Mutex
	base        *net.IPNet
	confDir     string
	ipamDir     string
	statePath   string
	uplink      string
	logger      *slog.Logger
	run         Commander
	allocations map[string]NetworkAllocation
}

type networkState struct {
	Version     int                          `json:"version"`
	Allocations map[string]NetworkAllocation `json:"allocations"`
}

func newNetworkAllocator(base, stateDir, confDir, ipamDir, uplink string, logger *slog.Logger, run Commander) (*networkAllocator, error) {
	if strings.TrimSpace(base) == "" {
		base = defaultWorkspaceNetworkBase
	}
	if strings.TrimSpace(confDir) == "" {
		confDir = defaultCNIConfDir
	}
	if strings.TrimSpace(ipamDir) == "" {
		ipamDir = defaultCNIIPAMDir
	}
	_, network, err := net.ParseCIDR(strings.TrimSpace(base))
	if err != nil || network.IP.To4() == nil {
		return nil, fmt.Errorf("workspace network base %q is not an IPv4 CIDR", base)
	}
	ones, bits := network.Mask.Size()
	if bits != 32 || ones > 30 {
		return nil, fmt.Errorf("workspace network base %q must be an IPv4 network with at least /30 subnets", base)
	}
	if err := os.MkdirAll(stateDir, 0o750); err != nil {
		return nil, fmt.Errorf("create state dir: %w", err)
	}
	if run == nil {
		run = execCommander{}
	}
	if logger == nil {
		logger = slog.Default()
	}
	allocator := &networkAllocator{
		base:      network,
		confDir:   confDir,
		ipamDir:   ipamDir,
		statePath: filepath.Join(stateDir, "networks.json"),
		uplink:    strings.TrimSpace(uplink),
		logger:    logger,
		run:       run,
	}
	allocations, err := loadNetworkState(allocator.statePath)
	if err != nil {
		return nil, err
	}
	for id, allocation := range allocations {
		if _, subnet, parseErr := net.ParseCIDR(allocation.Subnet); parseErr != nil ||
			network.Contains(subnet.IP) == false {
			return nil, fmt.Errorf("persisted network allocation for %s is outside %s", id, network.String())
		}
	}
	allocator.allocations = allocations
	return allocator, nil
}

// Ensure converges the workload's CNI network, routes and host firewall. It is
// safe to call before the container starts: iptables matches the bridge name
// once the CNI plugin creates it.
func (a *networkAllocator) Ensure(ctx context.Context, workloadID string, policy NetworkPolicy) (NetworkAllocation, bool, error) {
	if strings.TrimSpace(workloadID) == "" {
		return NetworkAllocation{}, false, errors.New("workload id is required for an isolated network")
	}
	a.mu.Lock()
	defer a.mu.Unlock()

	allocation, created, err := a.allocateLocked(workloadID)
	if err != nil {
		return NetworkAllocation{}, false, err
	}
	allowEgress := len(policy.Egress) > 0
	if created {
		if err := a.persistLocked(); err != nil {
			delete(a.allocations, workloadID)
			return NetworkAllocation{}, false, err
		}
	}
	if err := a.writeConflistLocked(allocation, allowEgress); err != nil {
		if created {
			a.releaseLocked(ctx, allocation)
		}
		return NetworkAllocation{}, false, err
	}
	uplink := ""
	if allowEgress {
		uplink, err = a.resolveUplinkLocked(ctx)
		if err != nil {
			if created {
				a.releaseLocked(ctx, allocation)
			}
			return NetworkAllocation{}, false, err
		}
		allocation.Uplink = uplink
		a.allocations[workloadID] = allocation
		if err := a.persistLocked(); err != nil {
			if created {
				a.releaseLocked(ctx, allocation)
			}
			return NetworkAllocation{}, false, err
		}
	}
	if err := a.ensureFirewallLocked(ctx, allocation, policy, uplink); err != nil {
		if created {
			a.releaseLocked(ctx, allocation)
		}
		return NetworkAllocation{}, false, err
	}
	return allocation, created, nil
}

// Release removes the workload's firewall, bridge, CNI config and persisted
// allocation. It is idempotent and best-effort for already-missing resources.
func (a *networkAllocator) Release(ctx context.Context, workloadID string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	allocation, ok := a.allocations[workloadID]
	if !ok {
		return nil
	}
	a.releaseLocked(ctx, allocation)
	return nil
}

// Reconcile releases allocations whose workload no longer exists and removes
// orphan CNI configs left by an interrupted process.
func (a *networkAllocator) Reconcile(ctx context.Context, live map[string]struct{}) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	for id, allocation := range a.allocations {
		if _, ok := live[id]; ok {
			continue
		}
		a.releaseLocked(ctx, allocation)
	}
	entries, err := os.ReadDir(a.confDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read CNI config dir: %w", err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, "90-"+workspaceNetworkPrefix) || !strings.HasSuffix(name, ".conflist") {
			continue
		}
		network := strings.TrimSuffix(strings.TrimPrefix(name, "90-"), ".conflist")
		known := false
		for _, allocation := range a.allocations {
			if allocation.Network == network {
				known = true
				break
			}
		}
		if !known {
			a.logger.Info("removing orphan workspace CNI config", "network", network)
			key := strings.TrimPrefix(network, workspaceNetworkPrefix)
			if key != "" && key != network {
				bridge := workspaceBridgePrefix + key
				chain := workspaceChainPrefix + key
				_ = a.runIptables(ctx, "", "-D", "FORWARD", "-i", bridge, "-j", chain)
				_ = a.runIptables(ctx, "", "-D", "FORWARD", "-i", bridge, "-o", bridge, "-j", "DROP")
				_ = a.runIptables(ctx, "", "-D", "INPUT", "-i", bridge, "-m", "conntrack", "--ctstate", "NEW", "-j", "DROP")
				_ = a.runIptables(ctx, "", "-F", chain)
				_ = a.runIptables(ctx, "", "-X", chain)
				_, _ = a.run.Run(ctx, "ip", "link", "del", bridge)
			}
			_ = os.Remove(filepath.Join(a.confDir, name))
		}
	}
	return nil
}

func (a *networkAllocator) allocateLocked(workloadID string) (NetworkAllocation, bool, error) {
	if allocation, ok := a.allocations[workloadID]; ok {
		return allocation, false, nil
	}
	count := 1 << uint(30-maskOnes(a.base.Mask))
	if count <= 0 {
		return NetworkAllocation{}, false, fmt.Errorf("workspace network base has no /30 subnets")
	}
	usedKeys := make(map[string]struct{}, len(a.allocations))
	usedSubnets := make(map[string]struct{}, len(a.allocations))
	for _, allocation := range a.allocations {
		usedKeys[allocation.Key] = struct{}{}
		usedSubnets[allocation.Subnet] = struct{}{}
	}
	seed := sha256.Sum256([]byte(workloadID))
	start := binary.BigEndian.Uint32(seed[:4])
	for probe := 0; probe < count; probe++ {
		value := start + uint32(probe)
		key := fmt.Sprintf("%08x", value)
		if _, used := usedKeys[key]; used {
			continue
		}
		index := int(value % uint32(count))
		subnet, gateway, err := a.subnetAt(index)
		if err != nil {
			return NetworkAllocation{}, false, err
		}
		if _, used := usedSubnets[subnet.String()]; used {
			continue
		}
		allocation := NetworkAllocation{
			WorkloadID: workloadID,
			Key:        key,
			Network:    workspaceNetworkPrefix + key,
			Bridge:     workspaceBridgePrefix + key,
			Subnet:     subnet.String(),
			Gateway:    gateway.String(),
		}
		a.allocations[workloadID] = allocation
		return allocation, true, nil
	}
	return NetworkAllocation{}, false, fmt.Errorf("%w: no free workspace subnets in %s", ErrCapacity, a.base.String())
}

func (a *networkAllocator) subnetAt(index int) (*net.IPNet, net.IP, error) {
	base := a.base.IP.To4()
	if base == nil {
		return nil, nil, errors.New("workspace network base is not IPv4")
	}
	value := binary.BigEndian.Uint32(base) + uint32(index)*4
	ip := make(net.IP, net.IPv4len)
	binary.BigEndian.PutUint32(ip, value)
	return &net.IPNet{IP: ip, Mask: net.CIDRMask(30, 32)}, offsetIP(ip, 1), nil
}

func (a *networkAllocator) writeConflistLocked(allocation NetworkAllocation, allowEgress bool) error {
	_, subnet, err := net.ParseCIDR(allocation.Subnet)
	if err != nil {
		return fmt.Errorf("parse allocated subnet %q: %w", allocation.Subnet, err)
	}
	container := offsetIP(subnet.IP, 2)
	routes := make([]map[string]string, 0, 1)
	if allowEgress {
		routes = append(routes, map[string]string{"dst": "0.0.0.0/0"})
	}
	conflist := map[string]any{
		"cniVersion": "1.0.0",
		"name":       allocation.Network,
		"plugins": []any{
			map[string]any{
				"type":        "bridge",
				"bridge":      allocation.Bridge,
				"isGateway":   true,
				"ipMasq":      false,
				"hairpinMode": true,
				"ipam": map[string]any{
					"type": "host-local",
					"ranges": [][]map[string]any{
						{
							{
								"subnet":     allocation.Subnet,
								"rangeStart": container.String(),
								"rangeEnd":   container.String(),
							},
						},
					},
					"routes": routes,
				},
			},
		},
	}
	data, err := json.MarshalIndent(conflist, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal CNI conflist: %w", err)
	}
	data = append(data, '\n')
	if err := os.MkdirAll(a.confDir, 0o755); err != nil {
		return fmt.Errorf("create CNI config dir: %w", err)
	}
	path := filepath.Join(a.confDir, "90-"+allocation.Network+".conflist")
	if existing, readErr := os.ReadFile(path); readErr == nil && bytes.Equal(existing, data) {
		return nil
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return fmt.Errorf("write CNI conflist: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("replace CNI conflist: %w", err)
	}
	return nil
}

func (a *networkAllocator) ensureFirewallLocked(ctx context.Context, allocation NetworkAllocation, policy NetworkPolicy, uplink string) error {
	chain := workspaceChainPrefix + allocation.Key
	if err := a.runIptables(ctx, "", "-N", chain); err != nil {
		if err := a.runIptables(ctx, "", "-F", chain); err != nil {
			return fmt.Errorf("prepare workspace firewall chain: %w", err)
		}
	} else if err := a.runIptables(ctx, "", "-F", chain); err != nil {
		return fmt.Errorf("flush workspace firewall chain: %w", err)
	}
	// Allow replies to node-initiated proxy traffic. Original-direction
	// connections must still match the current egress allowlist.
	if err := a.runIptables(ctx, "", "-A", chain,
		"-m", "conntrack", "--ctstate", "RELATED,ESTABLISHED", "--ctdir", "REPLY", "-j", "ACCEPT"); err != nil {
		return err
	}
	for _, rule := range policy.Egress {
		base := []string{"-A", chain, "-o", uplink, "-d", rule.CIDR}
		if rule.Protocol == "any" {
			base = append(base, "-j", "ACCEPT")
			if err := a.runIptables(ctx, "", base...); err != nil {
				return err
			}
			continue
		}
		for _, port := range rule.Ports {
			args := append(append([]string{}, base...),
				"-p", rule.Protocol, "-m", rule.Protocol, "--dport", strconv.Itoa(port), "-j", "ACCEPT")
			if err := a.runIptables(ctx, "", args...); err != nil {
				return err
			}
		}
	}
	if err := a.runIptables(ctx, "", "-A", chain, "-j", "DROP"); err != nil {
		return err
	}
	if err := a.ensureRule(ctx, "", []string{"-C", "FORWARD", "-i", allocation.Bridge, "-j", chain},
		[]string{"-I", "FORWARD", "1", "-i", allocation.Bridge, "-j", chain}); err != nil {
		return err
	}
	if err := a.ensureRule(ctx, "", []string{"-C", "FORWARD", "-i", allocation.Bridge, "-o", allocation.Bridge, "-j", "DROP"},
		[]string{"-I", "FORWARD", "1", "-i", allocation.Bridge, "-o", allocation.Bridge, "-j", "DROP"}); err != nil {
		return err
	}
	if err := a.ensureRule(ctx, "", []string{"-C", "INPUT", "-i", allocation.Bridge, "-m", "conntrack", "--ctstate", "NEW", "-j", "DROP"},
		[]string{"-I", "INPUT", "1", "-i", allocation.Bridge, "-m", "conntrack", "--ctstate", "NEW", "-j", "DROP"}); err != nil {
		return err
	}
	if len(policy.Egress) > 0 {
		if output, err := a.run.Run(ctx, "sysctl", "-w", "net.ipv4.ip_forward=1"); err != nil {
			return fmt.Errorf("enable IPv4 forwarding for workspace egress: %w: %s", err, strings.TrimSpace(string(output)))
		}
		if err := a.ensureRule(ctx, "nat",
			[]string{"-C", "POSTROUTING", "-s", allocation.Subnet, "!", "-d", allocation.Subnet, "-o", uplink, "-j", "MASQUERADE"},
			[]string{"-A", "POSTROUTING", "-s", allocation.Subnet, "!", "-d", allocation.Subnet, "-o", uplink, "-j", "MASQUERADE"}); err != nil {
			return err
		}
	} else if allocation.Uplink != "" {
		_ = a.runIptables(ctx, "nat", "-D", "POSTROUTING", "-s", allocation.Subnet, "!", "-d", allocation.Subnet,
			"-o", allocation.Uplink, "-j", "MASQUERADE")
	}
	if err := a.ensureRule(ctx, "ip6", []string{"-C", "FORWARD", "-i", allocation.Bridge, "-j", "DROP"},
		[]string{"-I", "FORWARD", "1", "-i", allocation.Bridge, "-j", "DROP"}); err != nil &&
		!isMissingBinary(err) {
		return err
	}
	return nil
}

func (a *networkAllocator) releaseLocked(ctx context.Context, allocation NetworkAllocation) {
	chain := workspaceChainPrefix + allocation.Key
	_ = a.runIptables(ctx, "", "-D", "FORWARD", "-i", allocation.Bridge, "-j", chain)
	_ = a.runIptables(ctx, "", "-D", "FORWARD", "-i", allocation.Bridge, "-o", allocation.Bridge, "-j", "DROP")
	_ = a.runIptables(ctx, "", "-D", "INPUT", "-i", allocation.Bridge, "-m", "conntrack", "--ctstate", "NEW", "-j", "DROP")
	uplink := allocation.Uplink
	if uplink == "" {
		uplink, _ = a.resolveUplinkLocked(ctx)
	}
	if uplink != "" {
		_ = a.runIptables(ctx, "nat", "-D", "POSTROUTING", "-s", allocation.Subnet, "!", "-d", allocation.Subnet,
			"-o", uplink, "-j", "MASQUERADE")
	}
	_ = a.runIptables(ctx, "", "-F", chain)
	_ = a.runIptables(ctx, "", "-X", chain)
	if out, err := a.run.Run(ctx, "ip", "link", "del", allocation.Bridge); err != nil {
		a.logger.Debug("remove workspace bridge", "bridge", allocation.Bridge, "err", err, "output", strings.TrimSpace(string(out)))
	}
	_ = os.Remove(filepath.Join(a.confDir, "90-"+allocation.Network+".conflist"))
	_ = os.RemoveAll(filepath.Join(a.ipamDir, allocation.Network))
	delete(a.allocations, allocation.WorkloadID)
	if err := a.persistLocked(); err != nil {
		a.logger.Warn("persist released workspace network", "workload", allocation.WorkloadID, "err", err)
	}
}

func (a *networkAllocator) ensureRule(ctx context.Context, table string, check, add []string) error {
	if err := a.runIptables(ctx, table, check...); err == nil {
		return nil
	}
	return a.runIptables(ctx, table, add...)
}

func (a *networkAllocator) resolveUplinkLocked(ctx context.Context) (string, error) {
	if a.uplink != "" {
		return a.uplink, nil
	}
	output, err := a.run.Run(ctx, "ip", "route", "show", "default")
	if err != nil {
		return "", fmt.Errorf("resolve default route for workspace egress: %w", err)
	}
	for _, line := range strings.Split(string(output), "\n") {
		fields := strings.Fields(line)
		for index := 0; index+1 < len(fields); index++ {
			if fields[index] == "dev" {
				return fields[index+1], nil
			}
		}
	}
	return "", errors.New("workspace egress is allowed but the node has no default route")
}

func (a *networkAllocator) runIptables(ctx context.Context, table string, args ...string) error {
	name := "iptables"
	command := make([]string, 0, len(args)+2)
	if table == "ip6" {
		name = "ip6tables"
	} else if table != "" {
		command = append(command, "-t", table)
	}
	command = append(command, args...)
	output, err := a.run.Run(ctx, name, command...)
	if err != nil {
		return fmt.Errorf("%s %s: %w: %s", name, strings.Join(command, " "), err, strings.TrimSpace(string(output)))
	}
	return nil
}

func (a *networkAllocator) persistLocked() error {
	state := networkState{Version: networkStateVersion, Allocations: a.allocations}
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal network state: %w", err)
	}
	tmp := a.statePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o640); err != nil {
		return fmt.Errorf("write network state: %w", err)
	}
	if err := os.Rename(tmp, a.statePath); err != nil {
		return fmt.Errorf("replace network state: %w", err)
	}
	return nil
}

func loadNetworkState(path string) (map[string]NetworkAllocation, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]NetworkAllocation{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read network state: %w", err)
	}
	var state networkState
	if err := json.Unmarshal(data, &state); err != nil {
		return nil, fmt.Errorf("parse network state %s: %w", path, err)
	}
	if state.Version != networkStateVersion {
		return nil, fmt.Errorf("unsupported network state version %d in %s", state.Version, path)
	}
	if state.Allocations == nil {
		state.Allocations = map[string]NetworkAllocation{}
	}
	return state.Allocations, nil
}

func maskOnes(mask net.IPMask) int {
	ones, _ := mask.Size()
	return ones
}

func offsetIP(ip net.IP, offset int) net.IP {
	value := binary.BigEndian.Uint32(ip.To4())
	out := make(net.IP, net.IPv4len)
	binary.BigEndian.PutUint32(out, value+uint32(offset))
	return out
}

func isMissingBinary(err error) bool {
	var execErr *exec.Error
	return errors.As(err, &execErr)
}
