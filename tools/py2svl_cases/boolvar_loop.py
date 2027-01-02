def countdown(n: int) -> int:
    ok = n > 0
    while ok:
        n = n - 1
        if n == 0:
            ok = False
    return n
print(countdown(3))
