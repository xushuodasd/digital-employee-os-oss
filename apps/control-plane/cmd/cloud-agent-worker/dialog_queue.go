package main

import (
	"github.com/deos/control-plane/internal/cloudagent/dialog"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
)

// dialogstore.Store implements the dialog worker's durable queue directly.
// Job and Message are type aliases in the dialog package, so no adapter or
// conversion layer is needed; this assertion keeps the contracts in lockstep.
var _ dialog.Store = (*dialogstore.Store)(nil)
