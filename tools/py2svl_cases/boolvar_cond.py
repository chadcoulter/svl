def f(n: int) -> int:
    ok = n > 0
    if ok:
        ok = False
    else:
        ok = True
    print(ok)
    return 0
print(f(3))
print(f(-1))
