package nodeagent

import (
	"context"
	"fmt"
	"sync"
)

// FakeRuntime records workload operations for idempotency tests.
type FakeRuntime struct {
	mu        sync.Mutex
	Node      NodeInfo
	Workloads map[string]WorkloadView
	Creates   int
	Starts    int
	Stops     int
	Deletes   int
}

func NewFakeRuntime(nodeID string) *FakeRuntime {
	return &FakeRuntime{
		Node:      NodeInfo{NodeID: nodeID, Backend: "fake"},
		Workloads: make(map[string]WorkloadView),
	}
}

func (f *FakeRuntime) GetNode(context.Context) (NodeInfo, error) {
	return f.Node, nil
}

func (f *FakeRuntime) GetWorkload(_ context.Context, id, orgID string) (WorkloadView, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	view, ok := f.Workloads[id]
	if !ok || view.Spec.OrgID != orgID {
		return WorkloadView{}, ErrNotFound
	}
	return view, nil
}

func (f *FakeRuntime) CreateWorkload(_ context.Context, spec WorkloadSpec) (WorkloadView, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Creates++
	if spec.ID == "" {
		return WorkloadView{}, fmt.Errorf("%w: id required", ErrInvalid)
	}
	if _, exists := f.Workloads[spec.ID]; exists {
		return WorkloadView{}, fmt.Errorf("%w: workload %s already exists", ErrConflict, spec.ID)
	}
	view := WorkloadView{
		Spec:    spec,
		Status:  "running",
		Desired: "running",
		Ready:   true,
	}
	f.Workloads[spec.ID] = view
	return view, nil
}

func (f *FakeRuntime) StartWorkload(_ context.Context, id, orgID string) (WorkloadView, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Starts++
	view, ok := f.Workloads[id]
	if !ok || view.Spec.OrgID != orgID {
		return WorkloadView{}, ErrNotFound
	}
	if view.Status == "running" || view.Status == "starting" {
		return WorkloadView{}, fmt.Errorf("%w: workload is already running", ErrConflict)
	}
	view.Status = "running"
	view.Desired = "running"
	view.Ready = true
	f.Workloads[id] = view
	return view, nil
}

func (f *FakeRuntime) StopWorkload(_ context.Context, id, orgID string) (WorkloadView, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Stops++
	view, ok := f.Workloads[id]
	if !ok || view.Spec.OrgID != orgID {
		return WorkloadView{}, ErrNotFound
	}
	view.Status = "stopped"
	view.Desired = "stopped"
	view.Ready = false
	f.Workloads[id] = view
	return view, nil
}

func (f *FakeRuntime) DeleteWorkload(_ context.Context, id, orgID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Deletes++
	view, ok := f.Workloads[id]
	if !ok || view.Spec.OrgID != orgID {
		return ErrNotFound
	}
	delete(f.Workloads, id)
	return nil
}
