# Self-assignment and mutually-assigned names in different branches are not
# circular: each reads the value bound before it (Python semantics).
n = 0
n = n
print(n)

def f(a: int) -> int:
    s = 0
    n = 1
    if a > 0:
        n = s
    else:
        s = n
    return s + n

print(f(1))
print(f(-1))
print(f(0))