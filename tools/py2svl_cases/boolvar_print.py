def f(n: int) -> int:
    a = n > 0
    b = n < 10
    print(a)
    print(b)
    if a and b:
        print("both")
    else:
        print("not both")
    return 0
print(f(7))
