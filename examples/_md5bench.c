
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/resource.h>
#include <openssl/md5.h>
#include <openssl/sha.h>

int main(int argc, char **argv) {
  int n = atoi(argv[1]);
  int use_md5 = argc > 2 && strcmp(argv[2], "md5") == 0;
  unsigned char out[32];
  char in[32];
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int i = 0; i < n; i++) {
    int l = snprintf(in, sizeof(in), "%d", i);
    if (use_md5) MD5((unsigned char *)in, l, out);
    else SHA256((unsigned char *)in, l, out);
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double dt = (t1.tv_sec - t0.tv_sec) + (t1.tv_nsec - t0.tv_nsec) / 1e9;
  struct rusage ru;
  getrusage(RUSAGE_SELF, &ru);
  printf("%d %.6f %.0f %ld\n", n, dt, n / dt, ru.ru_maxrss);
  return 0;
}
