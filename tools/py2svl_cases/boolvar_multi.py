def flag(n: int) -> int:
    ok = 5
    return ok + 1

def cond(n: int) -> int:
    ok = n > 0
    while ok:
        n = n - 1
        if n == 0:
            ok = False
    return n

print(flag(0))
print(cond(3))
