package containerruntime

import "testing"

func TestInspectParsesContainerAddress(t *testing.T) {
	inspectJSON := `[{
		"Id":"cid","Name":"/deos-x",
		"State":{"Status":"running","Running":true,"Paused":false,"ExitCode":0,"Pid":42},
		"NetworkSettings":{
			"IPAddress":"",
			"Networks":{
				"bridge":{"IPAddress":"172.17.0.9"},
				"other":{"IPAddress":""}
			}
		}
	}]`
	runtime, _ := fakeRuntime(t, func(args []string) ([]byte, error) {
		return []byte(inspectJSON), nil
	})
	state, err := runtime.Inspect(t.Context(), "deos-x")
	if err != nil {
		t.Fatalf("inspect: %v", err)
	}
	if state.Address != "172.17.0.9" {
		t.Fatalf("address = %q", state.Address)
	}
}

func TestInspectFallsBackToFlatAddress(t *testing.T) {
	inspectJSON := `[{
		"Id":"cid","Name":"/deos-x",
		"State":{"Status":"running","Running":true},
		"NetworkSettings":{"IPAddress":"10.0.0.7","Networks":{}}
	}]`
	runtime, _ := fakeRuntime(t, func(args []string) ([]byte, error) {
		return []byte(inspectJSON), nil
	})
	state, err := runtime.Inspect(t.Context(), "deos-x")
	if err != nil {
		t.Fatalf("inspect: %v", err)
	}
	if state.Address != "10.0.0.7" {
		t.Fatalf("address = %q", state.Address)
	}
}
