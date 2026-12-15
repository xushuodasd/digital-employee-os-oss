package httpapi

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/dailybrief"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/employee"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/terminal"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/deos/control-plane/internal/workspaceai"
)

// 业务处理器按产品模块拆分。每个模块结构嵌入 *Handlers，共享同一份核心依赖与
// 中间件，同时让模块自己的方法声明在独立类型上；根类型只保留跨模块能力。
// 嵌入指针还让现有 h.method 调用点继续通过方法提升工作。
type authHandlers struct {
	*Handlers
	authDeps
}

type appHandlers struct {
	*Handlers
	stopPersonalProgram store.StopPersonalProgram
}

type governanceHandlers struct{ *Handlers }

type employeeHandlers struct {
	*Handlers
	employeeDeps
}

type billingHandlers struct{ *Handlers }

type workspaceHandlers struct {
	*Handlers
	workspaceDeps
}

type desktopHandlers struct {
	*Handlers
	desktopDeps
}

func (h *Handlers) initModules() {
	h.authHandlers = &authHandlers{Handlers: h}
	h.appHandlers = &appHandlers{Handlers: h}
	h.workspaceHandlers = &workspaceHandlers{
		Handlers: h,
		workspaceDeps: workspaceDeps{
			workspaceReconciler: &workspace.Reconciler{Store: h.store},
		},
	}
	h.desktopHandlers = &desktopHandlers{Handlers: h}
	h.governanceHandlers = &governanceHandlers{Handlers: h}
	h.employeeHandlers = &employeeHandlers{Handlers: h}
	h.billingHandlers = &billingHandlers{Handlers: h}
}

type authDeps struct {
	desktopOffline    time.Duration
	portalDownloadURL string
}

type employeeDeps struct {
	dailyBriefStore *dailybrief.Store
	dailyBriefMail  bool
}

type desktopDeps struct {
	taskArtifacts interface {
		WriteTaskOutput(context.Context, domain.DesktopTask) error
	}
	qiyaoCatalog     string
	qiyaoWorker      *employee.RemoteWorker
	cloudAgentStore  *queue.Store
	cloudAgentDialog *dialogstore.Store
}

type workspaceDeps struct {
	workspaceReconciler         *workspace.Reconciler
	workspaceVolumes            nodeagent.Volumes
	workspaceProfile            workspace.Profile
	workspaceNodeBase           string
	workspaceWebOrigin          string
	personalProgramFrameOrigin  string
	workspaceWebHub             *workspaceWebHub
	personalProgram             *personalProgramLauncher
	terminalHub                 *terminal.Hub
	terminalDisabled            bool
	workspaceIdleConfigured     bool
	webFetcher                  webPageFetcher
	webAccessDisabled           bool
	aiEngineMode                string
	webSaveMaxBytes             int64
	workspaceAIKeys             *workspaceai.Service
	workspaceWebTransportOnce   sync.Once
	workspaceWebTransportClient *http.Transport
}
