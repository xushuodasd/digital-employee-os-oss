// Command alloc is a tiny workload used by runtime tests. It can hold memory,
// run for a while, or exit after a delay with a chosen exit code.
package main

import (
	"flag"
	"os"
	"runtime"
	"time"
)

var sink []byte

func main() {
	mb := flag.Int("mb", 0, "megabytes to allocate and keep resident")
	sleepFor := flag.Duration("sleep", 30*time.Second, "how long to stay running")
	exitAfter := flag.Duration("exit-after", 0, "exit after this duration")
	exitWith := flag.Int("exit-code", 0, "exit code used with -exit-after")
	flag.Parse()

	if *mb > 0 {
		data := make([]byte, *mb*1024*1024)
		for i := 0; i < len(data); i += 4096 {
			data[i] = byte(i)
		}
		sink = data
		runtime.KeepAlive(sink)
	}
	if *exitAfter > 0 {
		time.Sleep(*exitAfter)
		os.Exit(*exitWith)
	}
	time.Sleep(*sleepFor)
}
