# shellcheck shell=bash
# Linking steps for install.sh, which sources this file. Needs DOTFILES, HOME,
# BEGIN, END, ok and warn. Every function is safe to re-run.

# Print a backup path that does not exist yet, so older backups survive.
backup_path() {
  local bak="$1.dotfiles-bak" n=1
  while [ -e "$bak" ] || [ -L "$bak" ]; do bak="$1.dotfiles-bak.$n"; n=$((n + 1)); done
  printf '%s\n' "$bak"
}

# True if $1 is a link to repo path $2, or a dead link left by a moved repo.
_is_our_link() {
  [ -L "$1" ] || return 1
  [ "$1" -ef "$DOTFILES/$2" ] && return 0
  [ ! -e "$1" ] || return 1
  case "$(readlink "$1")" in */"$2") return 0 ;; *) return 1 ;; esac
}

# Keep ~/<dir> a real folder, so an app's logins and history stay out of the
# repo. Stow links the whole folder into the repo when it does not exist yet.
# Undo that here by moving everything git does not track back home. Files wait
# in a staging folder until the swap, so an interrupted run can resume.
ensure_private_dir() {
  local pkg="$1" dir="$2" home_dir="$HOME/$2" repo_dir="$DOTFILES/$1/$2"
  local stage="$HOME/$2.dotfiles-moving" entry name
  if _is_our_link "$home_dir" "$pkg/$dir"; then
    if [ -z "$(git -C "$DOTFILES" ls-files -- "$pkg/$dir" 2>/dev/null)" ]; then
      warn "$pkg: cannot tell tracked files from private ones, leaving ~/$dir alone"
      return 1
    fi
    mkdir -p -m 700 "$stage" || { warn "$pkg: could not create $stage"; return 1; }
    for entry in "$repo_dir"/* "$repo_dir"/.[!.]* "$repo_dir"/..?*; do
      [ -e "$entry" ] || [ -L "$entry" ] || continue
      name="${entry##*/}"
      [ -z "$(git -C "$DOTFILES" ls-files -- "$pkg/$dir/$name")" ] || continue
      if [ -e "$stage/$name" ] || [ -L "$stage/$name" ] || ! mv "$entry" "$stage/$name"; then
        warn "$pkg: could not move $entry to $stage, resolve by hand"
        return 1
      fi
    done
    rm "$home_dir" || { warn "$pkg: could not replace ~/$dir"; return 1; }
  fi
  if [ -d "$stage" ]; then
    if [ -e "$home_dir" ] || [ -L "$home_dir" ] || ! mv "$stage" "$home_dir"; then
      warn "$pkg: private files are waiting in $stage, move them to ~/$dir by hand"
      return 1
    fi
    ok "$pkg: moved private files out of the repo into ~/$dir"
  fi
  mkdir -p "$home_dir" || { warn "$pkg: could not create ~/$dir"; return 1; }
}

_stow() {
  stow --dir="$DOTFILES" --target="$HOME" --ignore='\.DS_Store' --ignore='pi-os-sandbox' "$@"
}

# Print the home-relative paths in Stow's conflict report (2.3 and 2.4 wording).
_stow_conflicts() {
  sed -E -n \
    -e 's/ since neither a link nor a directory.*$//' \
    -e 's/.* over existing (non-directory |directory )?target (.+)$/\2/p' \
    -e 's/.*existing target is (not owned by stow|neither a link nor a directory): (.+)$/\2/p'
}

# Link one package. One conflict makes Stow skip the whole package, so clear
# them first: replace our own old links, back up anything else that is real.
# The repo wins, which is why this does not use --adopt.
stow_package() {
  local pkg="$1" rel target bak err
  case "$pkg" in
    claude) ensure_private_dir claude .claude || return ;;
    codex)  ensure_private_dir codex .codex || return ;;
    omp)    _is_our_link "$HOME/pi-os-sandbox" omp/pi-os-sandbox && rm "$HOME/pi-os-sandbox" ;;
  esac
  while IFS= read -r rel; do
    target="$HOME/$rel"
    if _is_our_link "$target" "$pkg/$rel"; then
      rm "$target" && ok "$pkg: replacing old link $rel"
    elif [ -e "$target" ] && [ ! -L "$target" ]; then
      bak="$(backup_path "$target")"
      if mv "$target" "$bak"; then ok "$pkg: backed up $rel -> ${bak##*/}"
      else warn "$pkg: could not back up $rel"; fi
    fi
  done < <(_stow --simulate --restow "$pkg" 2>&1 | _stow_conflicts)
  if err="$(_stow --restow "$pkg" 2>&1)"; then ok "stow $pkg"
  else warn "stow $pkg: $(printf '%s' "$err" | tr '\n' ' ')"; fi
}

link_claude_skills() {
  if "$DOTFILES/agents/.agents/bin/link-claude-skills"; then ok "Claude Code skills linked"
  else warn "some Claude Code skills could not be linked"; fi
}

# Keep our fenced block in a shared shell file equal to $2. Lines outside the
# markers are never changed, and the file is backed up before any write.
sync_block() {
  local file="$1" body="$2" name="${1##*/}" want tmp bak
  want="$(printf '%s\n%s\n%s' "$BEGIN" "$body" "$END")"
  tmp="$(mktemp)" || { warn "$name: could not create a temporary file"; return; }
  if ! grep -qxF -e "$BEGIN" -e "$END" "$file" 2>/dev/null; then
    { [ ! -s "$file" ] || { cat "$file"; echo; }; printf '%s\n' "$want"; } > "$tmp"
  elif ! WANT="$want" BEGIN="$BEGIN" END="$END" awk '
      $0 == ENVIRON["BEGIN"] { if (begins++) exit 1; print ENVIRON["WANT"]; inside = 1; next }
      $0 == ENVIRON["END"]   { if (!inside) exit 1; inside = 0; next }
      !inside
      END { if (inside || !begins) exit 1 }' "$file" > "$tmp"; then
    warn "$name: dotfiles block markers are damaged, fix them by hand"
    rm -f "$tmp"; return
  fi
  if cmp -s "$tmp" "$file"; then
    ok "$name: dotfiles block up to date"
  else
    if [ -e "$file" ]; then
      bak="$(backup_path "$file")"
      cp -p "$file" "$bak" || { warn "$name: backup failed, left unchanged"; rm -f "$tmp"; return; }
      ok "$name: backed up -> ${bak##*/}"
    fi
    # Write in place to keep the file's permissions, or its link if it is one.
    if cat "$tmp" > "$file"; then ok "$name: dotfiles block written"
    else warn "$name: could not write dotfiles block"; fi
  fi
  rm -f "$tmp"
}
