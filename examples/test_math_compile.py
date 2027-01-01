from svl.compiler_wasm import compile_file_to_wasm

src = (
    'module test_math {\n'
    '  func main() type int {\n'
    '    let x: float = 1.0;\n'
    '    let s: float = sin(x);\n'
    '    let c: float = cos(x);\n'
    '    let e: float = exp(x);\n'
    '    let l: float = log(x);\n'
    '    let sq: float = sqrt(4.0);\n'
    '    let p: float = pow(2.0, 3.0);\n'
    '    let t: float = tan(x);\n'
    '    return 0;\n'
    '  }\n'
    '}\n'
)

wat = compile_file_to_wasm(src)
print('Math functions compile OK')
if 'f64.sin' in wat and 'f64.cos' in wat and 'f64.exp' in wat and 'f64.log' in wat and 'f64.sqrt' in wat and 'f64.pow' in wat:
    print('All f64 math ops present in WAT')
else:
    print('WARNING: some f64 ops missing')
    for op in ['f64.sin', 'f64.cos', 'f64.exp', 'f64.log', 'f64.sqrt', 'f64.pow']:
        if op not in wat:
            print(f'  Missing: {op}')
