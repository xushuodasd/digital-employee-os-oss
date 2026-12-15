package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestQiyaoOfficialAppCatalog(t *testing.T) {
	router, _ := newTestRouter()
	assertQiyaoOfficialAppCatalog(t, router)
}

func TestPostgresQiyaoOfficialAppCatalog(t *testing.T) {
	router, pool := setupPostgresDAST(t)
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(),
			"DELETE FROM official_app_user_state WHERE org_id = $1 AND owner_user_id = $2 AND app_id = 'official-quote'",
			demoOrgID, desktopUserID); err != nil {
			t.Errorf("clean up quote state: %v", err)
		}
	})
	assertQiyaoOfficialAppCatalog(t, router)
}

func assertQiyaoOfficialAppCatalog(t *testing.T, router http.Handler) {
	t.Helper()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	other := login(t, router, "other@deos.local", "other1234")
	catalog := "/v1/orgs/" + demoOrgID + "/apps"

	for _, app := range []struct {
		id, name, category string
		scopes             []string
	}{
		{"official-presentation", "PPT 生成器", "content", []string{"app.open", "deck.read", "deck.write"}},
		{"official-quote", "方案报价生成器", "sales", []string{"app.open"}},
		{"official-collaboration", "人机协作室", "operations", []string{"app.open"}},
		{"official-campus-food", "北理工园区吃什么", "生活与休闲", []string{"app.open"}},
		{"official-milk-tea", "奶茶选择器", "生活与休闲", []string{"app.open"}},
		{"official-accompaniment", "赛博伴奏器", "生活与休闲", []string{"app.open"}},
		{"official-handoff", "工作交接助手", "operations", []string{"app.open"}},
		{"official-enterprise-qa", "企业知识问答助手", "ai", []string{"app.open"}},
		{"official-sop", "SOP 规范过滤器", "operations", []string{"app.open"}},
		{"official-order-tracker", "订单追踪助手", "operations", []string{"app.open"}},
		{"official-finance", "财务 AI 数字员工", "ai", []string{"app.open"}},
		{"official-data-analysis", "企业数据分析数字员工", "ai", []string{"app.open"}},
		{"official-employee-training", "数字员工训练场", "ai", []string{"app.open"}},
		{"official-diagram", "架构流程图生成器", "operations", []string{"app.open"}},
		{"official-campaign", "投放员工", "sales", []string{"app.open"}},
		{"official-government-writing", "AI 公文协作助手", "content", []string{"app.open"}},
		{"official-contract-review", "法务与合同审阅助手", "operations", []string{"app.open"}},
		{"official-survey", "AI 问卷", "operations", []string{"app.open"}},
		{"official-tender", "招标助手", "operations", []string{"app.open"}},
		{"official-content", "内容员工", "content", []string{"app.open"}},
		{"official-customer-success", "增值服务员工", "sales", []string{"app.open"}},
		{"official-support", "客服员工", "operations", []string{"app.open"}},
		{"official-kanban", "项目任务看板", "operations", []string{"app.open"}},
		{"official-geo", "GEO 员工", "content", []string{"app.open"}},
		{"official-hr", "人事管理系统", "operations", []string{"app.open"}},
		{"official-whiteboard", "共享白板", "operations", []string{"app.open"}},
		{"official-screen-recorder", "画板录屏", "content", []string{"app.open"}},
		{"official-video-generation", "AI 视频生成", "content", []string{"app.open"}},
		{"official-video-editor", "视频剪辑", "content", []string{"app.open"}},
		{"official-meeting", "AI 会议纪要", "content", []string{"app.open"}},
		{"official-expenses", "发票报销工具", "operations", []string{"app.open"}},
		{"official-multidimensional-table", "AI 多维表格", "operations", []string{"app.open"}},
		{"official-sleep", "睡眠监测器", "生活与休闲", []string{"app.open"}},
		{"official-gesture-tree", "手势交互圣诞树", "生活与休闲", []string{"app.open"}},
		{"official-expert-distill", "专家经验蒸馏器", "ai", []string{"app.open"}},
		{"official-customer-profile", "客户画像分析器", "sales", []string{"app.open"}},
		{"official-poster", "AI 海报设计", "content", []string{"app.open"}},
		{"official-music", "AI 音乐生成", "content", []string{"app.open"}},
		{"official-ad-operations", "电商投流数字员工", "sales", []string{"app.open"}},
		{"official-match-three", "豌豆消消乐", "生活与休闲", []string{"app.open"}},
		{"official-product-3d", "3D 产品动画", "content", []string{"app.open"}},
		{"official-research-writing", "一站式论文写作平台", "content", []string{"app.open"}},
		{"official-three-kingdoms", "重生之我在三国当皇帝", "生活与休闲", []string{"app.open"}},
		{"official-tower-rpg", "魔塔题材游戏", "生活与休闲", []string{"app.open"}},
		{"official-spoken-english", "天天口语", "生活与休闲", []string{"app.open"}},
		{"official-desktop-pet", "桌宠模拟器", "生活与休闲", []string{"app.open"}},
	} {
		t.Run(app.id, func(t *testing.T) {
			for _, token := range []string{owner.Token, viewer.Token} {
				var list struct{ Items []domain.App }
				readCatalogResponse(t, doJSON(t, router, http.MethodGet, catalog, token, "", nil), http.StatusOK, &list)
				if idx := slices.IndexFunc(list.Items, func(item domain.App) bool { return item.ID == app.id }); idx == -1 {
					t.Fatalf("%s is missing from the catalog", app.id)
				} else if list.Items[idx].Installed {
					t.Fatalf("%s is installed before the owner installs it", app.id)
				}
			}

			detailPath := catalog + "/" + app.id
			var detail domain.AppDetail
			readCatalogResponse(t, doJSON(t, router, http.MethodGet, detailPath, owner.Token, "", nil), http.StatusOK, &detail)
			if detail.Name != app.name || detail.Category != app.category || detail.Entry != "apps/"+app.id ||
				detail.Type != "native" || detail.Distribution != "builtin" || detail.Status != "published" ||
				detail.Plan != "free" || detail.PriceCents != 0 || !slices.Equal(detail.Permissions, app.scopes) ||
				len(detail.Versions) != 1 || detail.Versions[0].Version != detail.Version ||
				detail.Versions[0].Changelog == "" || detail.Summary == "" || len(detail.DataAccess) == 0 {
				t.Fatalf("unexpected catalog detail: %+v", detail)
			}

			input := map[string]any{"version": detail.Version, "scopes": app.scopes}
			readCatalogResponse(t, doJSON(t, router, http.MethodPost, detailPath+"/install", viewer.Token, "viewer-"+app.id, input), http.StatusForbidden, nil)
			var installed domain.Install
			readCatalogResponse(t, doJSON(t, router, http.MethodPost, detailPath+"/install", owner.Token, "owner-"+app.id, input), http.StatusCreated, &installed)
			if installed.Status != "installed" || installed.Plan != "free" || !slices.Equal(installed.GrantedScopes, app.scopes) {
				t.Fatalf("unexpected installation: %+v", installed)
			}
			readCatalogResponse(t, doJSON(t, router, http.MethodGet, detailPath, viewer.Token, "", nil), http.StatusOK, &detail)
			if !detail.Installed || !slices.Equal(detail.GrantedScopes, app.scopes) {
				t.Fatalf("viewer cannot see the organization installation: %+v", detail)
			}
			var otherDetail domain.AppDetail
			otherPath := "/v1/orgs/" + other.User.OrgID + "/apps/" + app.id
			readCatalogResponse(t, doJSON(t, router, http.MethodGet, otherPath, other.Token, "", nil), http.StatusOK, &otherDetail)
			if otherDetail.Installed {
				t.Fatalf("%s shares the installation with another organization", app.id)
			}
		})
	}

	var legacyDeck domain.AppDetail
	readCatalogResponse(t, doJSON(t, router, http.MethodGet, catalog+"/deck", owner.Token, "", nil), http.StatusOK, &legacyDeck)
	if legacyDeck.Plan != "trial" || !slices.Equal(legacyDeck.Permissions, []string{"deck.read", "deck.write"}) {
		t.Fatalf("legacy Deck metadata changed: %+v", legacyDeck)
	}

	const quoteTitle = "报价验收草稿"
	quotePath := catalog + "/official-quote"
	statePath := quotePath + "/user-state"
	var state domain.OfficialAppUserState
	input := map[string]any{"revision": 0, "data": map[string]any{"title": quoteTitle}}
	readCatalogResponse(t, doJSON(t, router, http.MethodPut, statePath, owner.Token, "", input), http.StatusOK, &state)
	assertQuoteTitle := func() {
		t.Helper()
		var data struct{ Title string }
		if err := json.Unmarshal(state.Data, &data); err != nil || state.Revision != 1 || data.Title != quoteTitle {
			t.Fatalf("unexpected saved quote: %+v, error: %v", state, err)
		}
	}
	assertQuoteTitle()
	readCatalogResponse(t, doJSON(t, router, http.MethodGet, statePath, viewer.Token, "", nil), http.StatusOK, &state)
	if state.Revision != 0 || string(state.Data) != "{}" {
		t.Fatalf("viewer saw the owner's private quote: %+v", state)
	}
	readCatalogResponse(t, doJSON(t, router, http.MethodDelete, quotePath, owner.Token, "", nil), http.StatusNoContent, nil)
	readCatalogResponse(t, doJSON(t, router, http.MethodGet, statePath, owner.Token, "", nil), http.StatusNotFound, nil)
	readCatalogResponse(t, doJSON(t, router, http.MethodPost, quotePath+"/install", owner.Token, "reinstall-quote",
		map[string]any{"version": "1.0.0", "scopes": []string{"app.open"}}), http.StatusCreated, nil)
	readCatalogResponse(t, doJSON(t, router, http.MethodGet, statePath, owner.Token, "", nil), http.StatusOK, &state)
	assertQuoteTitle()
}

func readCatalogResponse(t *testing.T, response *httptest.ResponseRecorder, status int, body any) {
	t.Helper()
	if response.Code != status {
		t.Fatalf("status = %d, want %d: %.300s", response.Code, status, response.Body.String())
	}
	if body != nil {
		if err := json.Unmarshal(response.Body.Bytes(), body); err != nil {
			t.Fatalf("decode catalog response: %v", err)
		}
	}
}
