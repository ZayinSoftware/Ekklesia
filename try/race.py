"""race.py as-is | fixed: section 18's operator looks at the screen fifty times a second instead of once, and a
run that stands still ends after seven minutes and says what was on the screen."""
import sys
p = "scripts/test-backup-share-host.sh"
s = open(p).read()
def once(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a)
    s = s.replace(a, b)
once('''      ((waited++ < 1800)) || exit 1
      sleep 1
    done
  }
  shown --records "The address the platform owner''', '''      ((waited++ < 18000)) || exit 1
      sleep 0.02
    done
  }
  shown --records "The address the platform owner''')
once('timeout 1800 script -qfec "$(printf \'%q \' bash "$work/recovered-takeover.sh"', 'timeout 420 script -qfec "$(printf \'%q \' bash "$work/recovered-takeover.sh"')
once('fail "the install run did not take D over (${takeover_status}): ${output}"',
     'fail "the install run did not take D over (${takeover_status}): ${output} == the kit\'s terminal ends: $(tail -c 300 "$work/recovered-terminal")"')
if sys.argv[1] == "fixed":
    once('''  shown "Reset the password of owner@example.org."
  printf '%s\\n' "" "$recovered_kit" >&3
''', '''  shown "Reset the password of owner@example.org."
  # Only once it is asked for: until the password's container has ended, Docker reads this terminal, and
  # takes with it whatever is typed ahead.
  shown --records "When both copies are written, press Enter."
  printf '%s\\n' "" "$recovered_kit" >&3
''')
open(p, "w").write(s)
