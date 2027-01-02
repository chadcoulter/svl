def f(n: int) -> int:
    ok = n > 0
    return ok + 100

def g(n: int) -> int:
    ok = n
    return ok + 200

print(f(3))
print(f(-1))
print(g(4))
print(g(-1))
