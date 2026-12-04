/**
 * The `--label` a suite adds to every Docker container, network, and volume it creates itself,
 * outside Compose, so the CI sweeper (`scripts/ci-sweep.sh`) can find whatever a killed job left
 * behind (#299). The integration script sets `EKKLESIA_TEST_CI_LABEL` to the CI label and the
 * running worker's stack name (`scripts/lib/ci-project.sh`); outside that script it is unset, and
 * nothing is added.
 */
export function ciDockerLabel(): readonly string[] {
  const label = process.env.EKKLESIA_TEST_CI_LABEL;
  return label === undefined || label === "" ? [] : ["--label", label];
}
