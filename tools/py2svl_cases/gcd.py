def gcd(a: int, b: int) -> int:
    while b != 0:
        t = a % b
        a = b
        b = t
    return a

print(gcd(48, 18))
print(gcd(17, 5))
print(gcd(0, 7))
print(gcd(7, 0))
