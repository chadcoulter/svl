// Package runner executes compiled WAT (or SVL source) in-process with wasmtime-go,
// wiring the SVL host ABI (env.print/print_int/putc/read_key/clear/malloc/
// iterator_next/await) and capturing stdout plus the entry point's return value.
package runner

import (
	"bytes"
	"encoding/binary"
	"fmt"

	"github.com/bytecodealliance/wasmtime-go"

	"svl/go/internal/svl"
)

type Result struct {
	Out  string
	Ret  interface{} // i32 result, or nil for void
	Void bool
	Trap bool
	Err  error
}

// RunWat compiles WAT text, instantiates it with the host ABI, calls entry, and
// captures stdout and the return value. A wasm trap is reported via Trap/Err.
func RunWat(wat, entry string, stdin []byte) (*Result, error) {
	wasmBytes, err := wasmtime.Wat2Wasm(wat)
	if err != nil {
		return nil, fmt.Errorf("wat2wasm: %w", err)
	}
	engine := wasmtime.NewEngine()
	mod, err := wasmtime.NewModule(engine, wasmBytes)
	if err != nil {
		return nil, fmt.Errorf("module: %w", err)
	}
	store := wasmtime.NewStore(engine)
	linker := wasmtime.NewLinker(engine)

	var mem *wasmtime.Memory
	var buf bytes.Buffer
	var kb []byte
	haveInput := false

	linker.DefineFunc(store, "env", "print", func(ptr, length int32) {
		if mem == nil {
			return
		}
		data := mem.UnsafeData(store)
		p, n := int(ptr), int(length)
		if p < 0 || n < 0 || p+n > len(data) {
			return
		}
		buf.Write(data[p:p+n])
	})
	linker.DefineFunc(store, "env", "print_int", func(v int32) { fmt.Fprintf(&buf, "%d", v) })
	linker.DefineFunc(store, "env", "putc", func(c int32) { buf.WriteByte(byte(c)) })
	linker.DefineFunc(store, "env", "read_key", func() int32 {
		if !haveInput {
			kb = append([]byte{}, stdin...)
			haveInput = true
		}
		if len(kb) == 0 {
			return -1
		}
		b := kb[0]
		kb = kb[1:]
		return int32(b)
	})
	linker.DefineFunc(store, "env", "clear", func() {})
	linker.DefineFunc(store, "env", "malloc", func(n int32) int32 { return 1 << 20 })
	linker.DefineFunc(store, "env", "iterator_next", func(h int32) int32 { return 0 })
	linker.DefineFunc(store, "env", "await", func(x int32) int32 { return x })
	// str_len(ptr) -> byte length; str_at(ptr, i) -> codepoint at UTF-8 index i.
	linker.DefineFunc(store, "env", "str_len", func(ptr int32) int32 {
		if mem == nil { return 0 }
		data := mem.UnsafeData(store)
		p := int(ptr)
		if p < 0 || p+4 > len(data) { return 0 }
		n := int(binary.LittleEndian.Uint32(data[p : p+4]))
		start := p + 4
		count := 0
		for idx := start; idx < start+n; {
			b := data[idx]
			sz := 1
			switch {
			case b&0xE0 == 0xC0: sz = 2
			case b&0xF0 == 0xE0: sz = 3
			case b&0xF8 == 0xF0: sz = 4
			}
			idx += sz
			count++
		}
		return int32(count)
	})
	linker.DefineFunc(store, "env", "str_at", func(ptr, i int32) int32 {
		if mem == nil { return 0 }
		data := mem.UnsafeData(store)
		p := int(ptr)
		if p < 0 || p+4 > len(data) { return 0 }
		n := int(binary.LittleEndian.Uint32(data[p : p+4]))
		start := p + 4
		idx := start
		for c := 0; c < int(i); c++ {
			if idx >= start+n { return 0 }
			b := data[idx]
			sz := 1
			switch {
			case b&0xE0 == 0xC0: sz = 2
			case b&0xF0 == 0xE0: sz = 3
			case b&0xF8 == 0xF0: sz = 4
			}
			idx += sz
		}
		if idx >= start+n { return 0 }
		b := data[idx]
		switch {
		case b < 0x80:
			return int32(b)
		case b&0xE0 == 0xC0 && idx+1 < start+n:
			return int32(b&0x1F)<<6 | int32(data[idx+1]&0x3F)
		case b&0xF0 == 0xE0 && idx+2 < start+n:
			return int32(b&0x0F)<<12 | int32(data[idx+1]&0x3F)<<6 | int32(data[idx+2]&0x3F)
		case b&0xF8 == 0xF0 && idx+3 < start+n:
			return int32(b&0x07)<<18 | int32(data[idx+1]&0x3F)<<12 | int32(data[idx+2]&0x3F)<<6 | int32(data[idx+3]&0x3F)
		}
		return 0
	})

	inst, err := linker.Instantiate(store, mod)
	if err != nil {
		return nil, fmt.Errorf("instantiate: %w", err)
	}
	if e := inst.GetExport(store, "memory"); e != nil {
		mem = e.Memory()
	}
	fn := inst.GetFunc(store, entry)
	if fn == nil {
		return nil, fmt.Errorf("entry %q not exported", entry)
	}
	res, err := fn.Call(store)
	if err != nil {
		return &Result{Out: buf.String(), Trap: true, Err: err}, nil
	}
	return &Result{Out: buf.String(), Ret: res, Void: res == nil}, nil
}

// RunSource compiles SVL source and runs its entry point, feeding stdin to read_key.
func RunSource(src, stdin string) (*Result, error) {
	wat, entry, err := svl.CompileMain(src)
	if err != nil {
		return nil, err
	}
	return RunWat(wat, entry, []byte(stdin))
}

// FormatRet renders the return value the way the reference runner reports it.
func FormatRet(r *Result) string {
	if r.Void {
		return "None"
	}
	return fmt.Sprintf("%v", r.Ret)
}