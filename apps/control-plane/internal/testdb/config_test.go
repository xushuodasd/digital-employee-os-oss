package testdb

import (
	"strings"
	"testing"
)

func TestConfigurationRequiresRunnerProofBeforeConnecting(t *testing.T) {
	const owner = "postgres://deos:fixture@127.0.0.1:49152/deos_test_9ba87eb6efaf94ad2c0e82c020606477?sslmode=disable"
	const app = "postgres://deos_app:fixture@127.0.0.1:49152/deos_test_9ba87eb6efaf94ad2c0e82c020606477?sslmode=disable"
	const proof = "bec53349e9b20853770f2019a78a351a"

	for _, tc := range []struct {
		name      string
		owner     string
		app       string
		proof     string
		wantReady bool
		wantError bool
	}{
		{name: "unit tests without any configuration"},
		{name: "disposable database", owner: owner, app: app, proof: proof, wantReady: true},
		{name: "owner only", owner: owner, wantError: true},
		{name: "proof only", proof: proof, wantError: true},
		{name: "missing proof", owner: owner, app: app, wantError: true},
		{name: "wrong database", owner: strings.Replace(owner, "deos_test_9ba87eb6efaf94ad2c0e82c020606477", "deos", 1), app: app, proof: proof, wantError: true},
		{name: "different databases", owner: owner, app: strings.Replace(app, "9ba87eb6efaf94ad2c0e82c020606477", "e99acfbb8ed64edeb03c18593821a190", 1), proof: proof, wantError: true},
		{name: "different ports", owner: owner, app: strings.Replace(app, "49152", "49153", 1), proof: proof, wantError: true},
		{name: "non local endpoint", owner: strings.Replace(owner, "127.0.0.1", "example.invalid", 1), app: app, proof: proof, wantError: true},
		{name: "owner passed as application role", owner: owner, app: owner, proof: proof, wantError: true},
		{name: "pgx parameter override", owner: owner + "&host=example.invalid", app: app, proof: proof, wantError: true},
		{name: "multi host DSN", owner: strings.Replace(owner, ":49152/", ":49152,example.invalid:5432/", 1), app: app, proof: proof, wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg, ready, err := parseConfiguration(tc.owner, tc.app, tc.proof)
			if ready != tc.wantReady || (err != nil) != tc.wantError {
				t.Fatalf("ready = %t, error = %v; want ready = %t, error = %t", ready, err, tc.wantReady, tc.wantError)
			}
			if ready && (cfg.database != "deos_test_9ba87eb6efaf94ad2c0e82c020606477" || cfg.proof != proof) {
				t.Fatal("validated configuration lost the database identity")
			}
		})
	}
}

func TestConnectedIdentityRequiresDatabaseRoleAndProof(t *testing.T) {
	const database = "deos_test_9ba87eb6efaf94ad2c0e82c020606477"
	const proof = "bec53349e9b20853770f2019a78a351a"

	for _, tc := range []struct {
		name        string
		database    string
		currentUser string
		sessionUser string
		proof       string
		want        bool
	}{
		{name: "runner database", database: database, currentUser: "deos_app", sessionUser: "deos_app", proof: proof, want: true},
		{name: "wrong database", database: "deos", currentUser: "deos_app", sessionUser: "deos_app", proof: proof},
		{name: "role override", database: database, currentUser: "deos_app", sessionUser: "deos", proof: proof},
		{name: "missing marker", database: database, currentUser: "deos_app", sessionUser: "deos_app"},
		{name: "wrong marker", database: database, currentUser: "deos_app", sessionUser: "deos_app", proof: "e99acfbb8ed64edeb03c18593821a190"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := matchesIdentity(database, "deos_app", proof, tc.database, tc.currentUser, tc.sessionUser, tc.proof); got != tc.want {
				t.Fatalf("identity accepted = %t, want %t", got, tc.want)
			}
		})
	}
}
