# Git hooks export repository-local paths. A temporary repository must let
# Git discover its own index, object store and worktree from its directory.
fixture_git_vars="$(git rev-parse --local-env-vars)" || exit 2
while IFS= read -r fixture_git_var; do
  unset "$fixture_git_var"
done <<< "$fixture_git_vars"
unset fixture_git_var fixture_git_vars
