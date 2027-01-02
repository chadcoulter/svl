def dot(n: int) -> int:
    s = 0
    for i in range(n):
        for j in range(n):
            s = s + i * j
    return s

print(dot(4))
print(dot(0))
print(dot(1))
