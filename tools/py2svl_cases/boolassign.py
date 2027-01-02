def f(n: int) -> int:
    if (n > 0) and (n < 5):
        return 1
    if not (n < 0):
        return 2
    return 0
print(f(7))
print(f(20))
