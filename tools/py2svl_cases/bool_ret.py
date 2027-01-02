def is_pos(n: int) -> int:
    return n > 0

def inc(n: int) -> int:
    return n + 1

def f(n: int) -> int:
    print(is_pos(n))
    print(is_pos(-n))
    print(inc(is_pos(n)))
    if is_pos(n):
        print("yes")
    else:
        print("no")
    return is_pos(n) + 10

print(f(3))
print(f(-3))
