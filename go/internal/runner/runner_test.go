package runner

import (
	"fmt"
	"testing"
)

func runSourceInt(t *testing.T, source string) int {
	t.Helper()
	res, err := RunSource(source, "")
	if err != nil {
		t.Fatalf("RunSource: %v", err)
	}
	if res.Trap {
		t.Fatalf("RunSource trapped: %v", res.Err)
	}
	if res.Void || res.Ret == nil {
		t.Fatalf("RunSource returned void, expected int")
	}
	return int(retValue(res.Ret))
}

// retValue handles the int32/int64 variants wasmtime may return.
func retValue(v interface{}) int64 {
	switch n := v.(type) {
	case int32:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	default:
		panic(fmt.Sprintf("unexpected return type %T", v))
	}
}

const globalConstant = `module m {
  const N: int = 6
  func main() type int { return N }
}`

const globalConstantExpression = `module m {
  const N: int = 6
  func main() type int { return N * 2 }
}`

const nestedFunctionReturn = `module m {
  struct P { x: int }
  struct Q { p: P }
  func make() type Q { return Q{p: P{x: 7}} }
  func main() type int { let q = make() return q.p.x }
}`

const nestedStructLiteral = `module m {
  struct P { x: int }
  struct Q { p: P }
  func main() type int { let q = Q{p: P{x: 8}} return q.p.x }
}`

func TestGlobalConstantIsLoadedFromGlobal(t *testing.T) {
	got := runSourceInt(t, globalConstant)
	if got != 6 {
		t.Fatalf("global constant: got %d, want 6", got)
	}
}

func TestGlobalConstantInExpression(t *testing.T) {
	got := runSourceInt(t, globalConstantExpression)
	if got != 12 {
		t.Fatalf("global constant expression: got %d, want 12", got)
	}
}

func TestFunctionReturningStructAndNestedField(t *testing.T) {
	got := runSourceInt(t, nestedFunctionReturn)
	if got != 7 {
		t.Fatalf("function-return struct nested field: got %d, want 7", got)
	}
}

func TestNestedStructLiteralAndField(t *testing.T) {
	got := runSourceInt(t, nestedStructLiteral)
	if got != 8 {
		t.Fatalf("nested struct literal: got %d, want 8", got)
	}
}
