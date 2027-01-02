def total(xs: list) -> int:
    s = 0
    for i in range(len(xs)):
        s = s + xs[i]
    return s

def scale(xs: list, k: int) -> int:
    for i in range(len(xs)):
        xs[i] = xs[i] * k
    return xs[0] + xs[len(xs) - 1]

xs = [1, 2, 3, 4, 5]
print(total(xs))
print(scale(xs, 3))
print(xs[2])
print(len(xs))
print(xs[0])
