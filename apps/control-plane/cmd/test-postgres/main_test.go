package main

import "testing"

func TestPublishedPortRequiresLoopbackOnly(t *testing.T) {
	for _, tc := range []struct {
		name   string
		output string
		want   string
	}{
		{name: "local binding", output: "127.0.0.1:49152\n", want: "49152"},
		{name: "public binding", output: "0.0.0.0:49152\n"},
		{name: "additional public mapping", output: "127.0.0.1:49152\n0.0.0.0:49152\n"},
		{name: "wrong port", output: "127.0.0.1:65536\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := publishedPort(tc.output)
			if got != tc.want || (err != nil) != (tc.want == "") {
				t.Fatalf("got = %q, error = %v; want = %q", got, err, tc.want)
			}
		})
	}
}

func TestExplicitImageNeverPulls(t *testing.T) {
	const mirror = "docker.m.daocloud.io/library/postgres:16-alpine"
	image, pull := postgresImage(mirror)
	if image != mirror || pull != "never" {
		t.Fatalf("override got image %q with pull policy %q", image, pull)
	}
	if image, pull := postgresImage(""); image != "postgres:16-alpine" || pull != "missing" {
		t.Fatalf("default got image %q with pull policy %q", image, pull)
	}
}

func TestDockerHostRequiresLocalSocket(t *testing.T) {
	for _, tc := range []struct {
		host string
		want bool
	}{
		{host: "unix:///var/run/docker.sock", want: true},
		{host: "npipe:////./pipe/dockerDesktopLinuxEngine", want: true},
		{host: "ssh://server.example.invalid"},
		{host: "tcp://127.0.0.1:2375"},
		{host: "npipe:////remote/pipe/docker_engine"},
	} {
		if got := isLocalDockerHost(tc.host); got != tc.want {
			t.Errorf("%q accepted = %t, want %t", tc.host, got, tc.want)
		}
	}
}
