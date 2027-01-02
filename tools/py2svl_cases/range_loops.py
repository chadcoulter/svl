def sum_range(n: int) -> int:
    total = 0
    for i in range(n):
        total = total + i
    return total

print(sum_range(10))
print(sum_range(0))
print(sum_range(1))

def step_range(n: int) -> int:
    total = 0
    for i in range(0, n, 3):
        total = total + i
    return total

print(step_range(10))
print(step_range(0))
print(step_range(2))

def neg_step(n: int) -> int:
    total = 0
    for i in range(n, 0, -2):
        total = total + i
    return total

print(neg_step(10))
print(neg_step(1))
print(neg_step(0))
