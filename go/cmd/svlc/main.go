// Command svlc compiles and runs SVL.
//
//	svlc build <in.svl>        write <in.svl>.wat
//	svlc run   <in.svl> [in]   compile and execute, print stdout and the return value
//	svlc runwat <in.wat> [in]  run a pre-compiled WAT module (entry from SVL_ENTRY or "main")
package main

import (
	"fmt"
	"os"
	"strings"

	"svl/go/internal/runner"
	"svl/go/internal/svl"
)

func usage() {
	fmt.Fprintf(os.Stderr, "usage: svlc <build|run|runwat> <file> [stdin-file]\n")
	os.Exit(2)
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "error:", err)
	os.Exit(1)
}

func main() {
	if len(os.Args) < 3 {
		usage()
	}
	cmd, path := os.Args[1], os.Args[2]
	var stdin []byte
	if len(os.Args) >= 4 {
		var err error
		stdin, err = os.ReadFile(os.Args[3])
		if err != nil {
			fail(err)
		}
	}
	src, err := os.ReadFile(path)
	if err != nil {
		fail(err)
	}

	switch cmd {
	case "build":
		wat, entry, err := svl.CompileMain(string(src))
		if err != nil {
			fail(err)
		}
		out := path + ".wat"
		if err := os.WriteFile(out, []byte(wat), 0o644); err != nil {
			fail(err)
		}
		fmt.Fprintf(os.Stderr, "wrote %s (entry %s)\n", out, entry)
	case "run":
		wat, entry, err := svl.CompileMain(string(src))
		if err != nil {
			fail(err)
		}
		res, err := runner.RunWat(wat, entry, stdin)
		if err != nil {
			fail(err)
		}
		os.Stdout.WriteString(res.Out)
		if res.Trap {
			fmt.Fprintf(os.Stderr, "[trap: %v]\n", res.Err)
			os.Exit(3)
		}
		if res.Void {
			fmt.Printf("[%s() returned None]\n", entry)
		} else {
			fmt.Printf("[%s() returned %v]\n", entry, res.Ret)
		}
	case "runwat":
		wat, err := os.ReadFile(path)
		if err != nil {
			fail(err)
		}
		entry := os.Getenv("SVL_ENTRY")
		if entry == "" {
			entry = "main"
		}
		res, err := runner.RunWat(string(wat), entry, stdin)
		if err != nil {
			fail(err)
		}
		os.Stdout.WriteString(res.Out)
		if res.Trap {
			fmt.Fprintf(os.Stderr, "[trap: %v]\n", res.Err)
			os.Exit(3)
		}
		if res.Void {
			fmt.Printf("[returned None]\n")
		} else {
			fmt.Printf("[returned %v]\n", res.Ret)
		}
	default:
		usage()
	}
	_ = strings.TrimSpace
}