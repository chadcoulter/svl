package svl

// Type is a declared type. Scalar types are Int/Float/Bool/String/Void;
// Struct names refer to a struct declaration.
type Type struct {
	Kind string // "int","float","bool","string","void","struct"
	Name string // struct name when Kind == "struct"
}

func scalarType(kind string) *Type { return &Type{Kind: kind} }
func structType(name string) *Type { return &Type{Kind: "struct", Name: name} }

// Block is a sequence of statements.
type Block struct {
	Stmts []Stmt
}

func (*Block) stmtNode() {}

// Stmt implementations.
type Stmt interface{ stmtNode() }

type LetStmt struct {
	Name     string
	TypeAnn  *Type // optional
	Value    Expr
	Line     int
	IsConst  bool
}

type AssignStmt struct {
	Target Expr // Ident, IndexExpr, or FieldAccess
	Op     string // "=", "+=", "-=", "*=", "/=", "%="
	Value  Expr
	Line   int
}

type ExprStmt struct{ Expr Expr; Line int }

type IfStmt struct {
	Cond Expr
	Then *Block
	Else Stmt // *Block or *IfStmt (else-if); nil if absent
	Line int
}

type WhileStmt struct {
	Cond Expr
	Body *Block
	Line int
}

type ForStmt struct {
	Var      string
	Start    Expr // range start (nil for array-for)
	End      Expr // range end (exclusive) or nil
	Iterable Expr // array for-in
	Body     *Block
	IsArray  bool
	Line     int
}

type ReturnStmt struct {
	Value    Expr
	HasValue bool
	Line     int
}

type AssertStmt struct{ Cond Expr; Line int }

type BreakStmt    struct{ Line int }
type ContinueStmt struct{ Line int }

type BlockStmt struct {
	Block *Block
	Line  int
}

// Expr implementations.
type Expr interface{ exprNode() }

type Literal struct {
	Kind string // "int","float","bool","string","null"
	Val  string
	Line int
}

type Ident struct {
	Name string
	Line int
}

type Unary struct {
	Op      string // "-","!","~","+"
	Operand Expr
	Line    int
}

type Binary struct {
	Op    string
	Left  Expr
	Right Expr
	Line  int
}

// IfExpr is `if cond then a else b` used as an expression.
type IfExpr struct {
	Cond, Then, Else Expr
	Line             int
}

type CallExpr struct {
	Callee string
	Args   []Expr
	Line   int
}

type IndexExpr struct {
	Source Expr
	Index  Expr
	Line   int
}

type FieldAccess struct {
	Source Expr
	Name   string
	Line   int
}

type ArrayLit struct {
	Elements []Expr
	Line     int
}

type FieldInit struct {
	Name  string
	Value Expr
}

type StructLit struct {
	Name   string
	Fields []FieldInit
	Line   int
}

type MatchArm struct {
	Pattern string // integer literal text or "_"
	Body    Expr
	Line    int
}

type MatchExpr struct {
	Subject Expr
	Arms    []MatchArm
	Line    int
}

// Declarations.

type StructDecl struct {
	Name   string
	Fields []Field
	Line   int
}

type Field struct {
	Name string
	Type *Type
}

type Param struct {
	Name string
	Type *Type
}

type FuncDecl struct {
	Name     string
	Params   []Param
	Return   *Type // nil = void
	Body     *Block
	IsMain   bool
	Line     int
}

type VarDecl struct {
	Name string
	Type *Type // optional
	Value Expr
	Const bool
	Line  int
}

type Program struct {
	Name     string
	Structs  []*StructDecl
	Funcs    []*FuncDecl
	Globals  []*VarDecl // top-level const/var
}

func (*LetStmt) stmtNode() {}
func (*AssignStmt) stmtNode() {}
func (*ExprStmt) stmtNode() {}
func (*IfStmt) stmtNode() {}
func (*WhileStmt) stmtNode() {}
func (*ForStmt) stmtNode() {}
func (*ReturnStmt) stmtNode() {}
func (*AssertStmt) stmtNode() {}
func (*BreakStmt) stmtNode() {}
func (*ContinueStmt) stmtNode() {}
func (*BlockStmt) stmtNode() {}

func (*Literal) exprNode() {}
func (*Ident) exprNode() {}
func (*Unary) exprNode() {}
func (*Binary) exprNode() {}
func (*IfExpr) exprNode() {}
func (*CallExpr) exprNode() {}
func (*IndexExpr) exprNode() {}
func (*FieldAccess) exprNode() {}
func (*ArrayLit) exprNode() {}
func (*StructLit) exprNode() {}
func (*MatchExpr) exprNode() {}