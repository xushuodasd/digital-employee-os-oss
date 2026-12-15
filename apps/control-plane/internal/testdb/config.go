// Package testdb opens only the disposable PostgreSQL database provisioned by
// cmd/test-postgres. It is for integration tests, including migration fixtures.
package testdb

import (
	"encoding/hex"
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
)

const (
	OwnerURLEnv = "TEST_MIGRATION_DATABASE_URL"
	AppURLEnv   = "TEST_DATABASE_URL"
	ProofEnv    = "DEOS_TEST_POSTGRES_PROOF"
	NamePrefix  = "deos_test_"
	OwnerRole   = "deos"
	AppRole     = "deos_app"
)

type configuration struct {
	ownerURL string
	appURL   string
	port     uint16
	database string
	proof    string
}

func parseConfiguration(ownerURL, appURL, proof string) (configuration, bool, error) {
	if ownerURL == "" && appURL == "" && proof == "" {
		return configuration{}, false, nil
	}
	if !validID(proof) || ownerURL == "" || appURL == "" {
		return configuration{}, false, errors.New("run ./cmd/test-postgres to provision both roles and database proof")
	}
	ownerPort, ownerDB, err := parseURL(ownerURL, OwnerRole)
	if err != nil {
		return configuration{}, false, err
	}
	appPort, appDB, err := parseURL(appURL, AppRole)
	if err != nil {
		return configuration{}, false, err
	}
	if ownerPort != appPort || ownerDB != appDB {
		return configuration{}, false, errors.New("test database roles must use the same disposable database and port")
	}
	return configuration{ownerURL: ownerURL, appURL: appURL, port: ownerPort, database: ownerDB, proof: proof}, true, nil
}

func parseURL(raw, role string) (uint16, string, error) {
	invalid := errors.New("invalid test database URL for " + role + "; run ./cmd/test-postgres")
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "postgres" || u.User == nil || u.User.Username() != role ||
		u.RawQuery != "sslmode=disable" || u.Fragment != "" || u.RawPath != "" {
		return 0, "", invalid
	}
	password, ok := u.User.Password()
	host, port, err := net.SplitHostPort(u.Host)
	if !ok || password == "" || err != nil || host != "127.0.0.1" {
		return 0, "", invalid
	}
	portNumber, err := strconv.ParseUint(port, 10, 16)
	if err != nil || portNumber == 0 {
		return 0, "", invalid
	}
	database, ok := strings.CutPrefix(u.Path, "/"+NamePrefix)
	if !ok || !validID(database) {
		return 0, "", invalid
	}
	return uint16(portNumber), NamePrefix + database, nil
}

func validID(value string) bool {
	if len(value) != 32 || strings.ToLower(value) != value {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func matchesIdentity(database, role, proof, actualDatabase, currentUser, sessionUser, actualProof string) bool {
	return database == actualDatabase && role == currentUser && role == sessionUser && proof == actualProof
}
