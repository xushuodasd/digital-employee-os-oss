// Command test-postgres runs control-plane tests in a new, disposable
// PostgreSQL container. Optional arguments are passed to go test.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/deos/control-plane/internal/testdb"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, tests []string) (result error) {
	host, err := localDockerHost(ctx)
	if err != nil {
		return err
	}
	database := testdb.NamePrefix + randomID()
	proof, ownerPassword, appPassword := randomID(), randomID(), randomID()
	image, pull := postgresImage(os.Getenv("DEOS_TEST_POSTGRES_IMAGE"))
	if strings.HasPrefix(image, "-") {
		return errors.New("invalid DEOS_TEST_POSTGRES_IMAGE")
	}

	start := docker(ctx, host, "run", "--detach",
		"--name", database, "--label", "org.deos.disposable-postgres=true",
		"--publish", "127.0.0.1::5432", "--pull", pull,
		"--env", "POSTGRES_PASSWORD", "--env", "POSTGRES_DB="+database,
		"--env", "POSTGRES_USER="+testdb.OwnerRole, image)
	start.Env = append(start.Environ(), "POSTGRES_PASSWORD="+ownerPassword)
	start.Stderr = os.Stderr
	out, err := start.Output()
	if err != nil {
		return fmt.Errorf("start disposable PostgreSQL container: %w", err)
	}
	containerID := strings.TrimSpace(string(out))
	if _, err := hex.DecodeString(containerID); err != nil || len(containerID) != 64 {
		return errors.New("Docker did not return a full container ID")
	}
	defer func() {
		// An interrupted test context must not prevent cleanup of this container.
		cleanup, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := docker(cleanup, host, "rm", "--force", "--volumes", containerID).Run(); err != nil {
			result = errors.Join(result, fmt.Errorf("remove disposable PostgreSQL container %s: %w", containerID, err))
		}
	}()

	portOutput, err := docker(ctx, host, "port", containerID, "5432/tcp").Output()
	if err != nil {
		return fmt.Errorf("read PostgreSQL container port: %w", err)
	}
	port, err := publishedPort(string(portOutput))
	if err != nil {
		return err
	}
	if err := ready(ctx, host, containerID, database); err != nil {
		return err
	}

	// The image's initial role owns the brand-new database. Mark it and create
	// the application role in this container before any test can run migrations.
	setup := docker(ctx, host, "exec", "--interactive", "--env", "PGPASSWORD", containerID,
		"psql", "--no-psqlrc", "--host", "127.0.0.1", "--username", testdb.OwnerRole,
		"--dbname", database, "--set", "ON_ERROR_STOP=1", "--single-transaction", "--file", "-")
	setup.Env = append(setup.Environ(), "PGPASSWORD="+ownerPassword)
	setup.Stdin = strings.NewReader(fmt.Sprintf(
		"CREATE ROLE %s LOGIN PASSWORD '%s';\nCOMMENT ON DATABASE %s IS '%s';\n",
		testdb.AppRole, appPassword, database, proof))
	if err := setup.Run(); err != nil {
		return fmt.Errorf("initialize disposable database proof and roles: %w", err)
	}

	fmt.Println("Running control-plane tests with an isolated PostgreSQL database")
	args := []string{"test", "-p=1", "-parallel=1", "-count=1"}
	if len(tests) == 0 {
		tests = []string{"./..."}
	}
	cmd := exec.CommandContext(ctx, "go", append(args, tests...)...) // #nosec G702 -- local test runner uses fixed tool names and internal flags
	cmd.Env = append(cmd.Environ(), "PGSERVICE=", "PGSERVICEFILE=",
		testdb.OwnerURLEnv+"="+databaseURL(testdb.OwnerRole, ownerPassword, port, database),
		testdb.AppURLEnv+"="+databaseURL(testdb.AppRole, appPassword, port, database),
		testdb.ProofEnv+"="+proof)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("control-plane PostgreSQL tests: %w", err)
	}
	return nil
}

func localDockerHost(ctx context.Context) (string, error) {
	host := os.Getenv("DOCKER_HOST")
	if host == "" || os.Getenv("DOCKER_CONTEXT") != "" {
		out, err := exec.CommandContext(ctx, "docker", "context", "inspect",
			"--format", "{{.Endpoints.docker.Host}}").Output()
		if err != nil {
			return "", fmt.Errorf("inspect local Docker context: %w", err)
		}
		host = strings.TrimSpace(string(out))
	}
	if !isLocalDockerHost(host) {
		return "", errors.New("PostgreSQL tests require a local Docker socket or named pipe")
	}
	return host, nil
}

func isLocalDockerHost(host string) bool {
	return strings.HasPrefix(host, "unix:///") || strings.HasPrefix(host, "npipe:////./pipe/")
}

func docker(ctx context.Context, host string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "docker", append([]string{"--host", host}, args...)...) // #nosec G702 -- local test runner uses fixed tool names and internal flags
	cmd.Env = append(cmd.Environ(), "DOCKER_CONTEXT=", "DOCKER_HOST=")
	return cmd
}

func postgresImage(override string) (image, pull string) {
	if override != "" {
		return override, "never"
	}
	return "postgres:16-alpine", "missing"
}

func publishedPort(output string) (string, error) {
	host, port, err := net.SplitHostPort(strings.TrimSpace(output))
	if err != nil || host != "127.0.0.1" {
		return "", errors.New("Docker must publish PostgreSQL only on 127.0.0.1")
	}
	value, err := strconv.ParseUint(port, 10, 16)
	if err != nil || value == 0 {
		return "", errors.New("Docker did not publish a valid PostgreSQL port")
	}
	return port, nil
}

func ready(ctx context.Context, host, id, database string) error {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		// TCP is used so the entrypoint's temporary Unix-socket server does
		// not count as an initialized server.
		if err := docker(ctx, host, "exec", id, "pg_isready",
			"--host", "127.0.0.1", "--username", testdb.OwnerRole, "--dbname", database).Run(); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("wait for disposable PostgreSQL: %w", ctx.Err())
		case <-tick.C:
		}
	}
}

func randomID() string {
	var id [16]byte
	rand.Read(id[:])
	return hex.EncodeToString(id[:])
}

func databaseURL(role, password, port, database string) string {
	u := url.URL{
		Scheme: "postgres", User: url.UserPassword(role, password),
		Host: net.JoinHostPort("127.0.0.1", port), Path: "/" + database,
		RawQuery: "sslmode=disable",
	}
	return u.String()
}
