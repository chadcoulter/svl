def f(n: int) -> int:
    s = 0
    for i in range(n):
        s = s + i
    for j in range(n):
        s = s + j * 2
    return s
print(f(5))
