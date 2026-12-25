"""Run the linking steps against a temporary home folder. Needs stow and git."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
PACKAGES = "agents claude codex ghostty herdr omp pi pi-ollama starship tmux zsh"
BEGIN = "# >>> christian dotfiles >>>"
END = "# <<< christian dotfiles <<<"
PRELUDE = f"""
set -uo pipefail
BEGIN='{BEGIN}'; END='{END}'
ok() {{ echo "ok: $*"; }}
warn() {{ echo "WARN: $*"; }}
. "$DOTFILES/links.sh"
"""


class LinkTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve() / "home"
        # Not ~/dotfiles, so a hardcoded location would fail here.
        self.repo = self.home / "code" / "my dotfiles"
        self.repo.mkdir(parents=True)
        files = subprocess.run(
            ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            cwd=ROOT, check=True, capture_output=True, text=True).stdout.split("\0")
        for name in filter(None, files):
            source, target = ROOT / name, self.repo / name
            if not os.path.lexists(source):
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target, follow_symlinks=False)
        self.git("init", "-q")
        self.git("add", "-A")

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.repo, check=True,
                              capture_output=True, text=True).stdout

    def run_bash(self, code):
        env = {**os.environ, "HOME": str(self.home), "DOTFILES": str(self.repo)}
        result = subprocess.run(["bash", "-c", PRELUDE + code], env=env, cwd="/",
                                capture_output=True, text=True)
        return result.stdout + result.stderr

    def link(self, packages=PACKAGES):
        return self.run_bash(f"for p in {packages}; do stow_package $p; done; link_claude_skills")

    def snapshot(self):
        found = {}
        for folder, dirs, files in os.walk(self.home):
            if Path(folder) == self.home:
                dirs.remove("code")
            for name in dirs + files:
                path = Path(folder, name)
                found[str(path)] = os.readlink(path) if path.is_symlink() else path.is_dir() or path.read_text()
        return found

    def assert_settled(self, packages=PACKAGES):
        before = self.snapshot()
        output = self.link(packages)
        self.assertNotIn("WARN", output)
        self.assertEqual(before, self.snapshot())

    def test_fresh_home(self):
        self.assertNotIn("WARN", self.link())
        shared = (self.repo / "agents/.agents/AGENTS.md").read_text()
        for path in (".codex/AGENTS.md", ".pi/agent/AGENTS.md", ".omp/agent/AGENTS.md"):
            self.assertEqual((self.home / path).read_text(), shared)
        self.assertTrue((self.home / ".omp/agent/extensions/pi-os-sandbox.ts").exists())
        self.assertFalse(os.path.lexists(self.home / "pi-os-sandbox"))
        for name in (".claude", ".codex"):
            self.assertFalse((self.home / name).is_symlink())
            (self.home / name / "auth.json").write_text("secret")
        skills = {p.parent.name for p in (self.repo / "agents/.agents/skills").glob("*/SKILL.md")}
        self.assertEqual({p.name for p in (self.home / ".claude/skills").iterdir()}, skills)
        self.assert_settled()
        self.assertEqual(self.git("status", "--porcelain", "--ignored").count("auth.json"), 0)

    def test_logins_move_out_of_the_repo(self):
        for name in ("claude", "codex"):
            (self.home / f".{name}").symlink_to(self.repo / name / f".{name}")
            (self.home / f".{name}/auth.json").write_text(name)
            (self.home / f".{name}/sessions").mkdir()
            (self.home / f".{name}/sessions/one").write_text("log")
        self.assertNotIn("WARN", self.link())
        for name in ("claude", "codex"):
            self.assertFalse((self.home / f".{name}").is_symlink())
            self.assertEqual((self.home / f".{name}/auth.json").read_text(), name)
            self.assertEqual((self.home / f".{name}/sessions/one").read_text(), "log")
            self.assertEqual(len(list((self.repo / name / f".{name}").iterdir())), 1)
        self.assert_settled()

    def test_interrupted_move_resumes(self):
        (self.home / ".codex").symlink_to(self.repo / "codex/.codex")
        (self.repo / "codex/.codex/history").write_text("history")
        stage = self.home / ".codex.dotfiles-moving"
        stage.mkdir()
        (stage / "auth.json").write_text("secret")
        self.assertNotIn("WARN", self.link())
        self.assertEqual((self.home / ".codex/auth.json").read_text(), "secret")
        self.assertEqual((self.home / ".codex/history").read_text(), "history")
        self.assertFalse(stage.exists())

    def test_moved_private_file_never_overwrites(self):
        (self.home / ".codex").symlink_to(self.repo / "codex/.codex")
        (self.repo / "codex/.codex/auth.json").write_text("new")
        stage = self.home / ".codex.dotfiles-moving"
        stage.mkdir()
        (stage / "auth.json").write_text("old")
        self.assertIn("WARN", self.link("codex"))
        self.assertEqual((stage / "auth.json").read_text(), "old")
        self.assertEqual((self.repo / "codex/.codex/auth.json").read_text(), "new")

    def test_conflicts(self):
        (self.repo / "agents/.DS_Store").write_text("finder")
        (self.home / ".DS_Store").write_text("mine")
        (self.home / ".claude").mkdir()
        (self.home / ".claude/CLAUDE.md").symlink_to(self.repo / "claude/.claude/CLAUDE.md")
        (self.home / ".agents").symlink_to("old/dotfiles/agents/.agents")
        (self.home / "pi-os-sandbox").symlink_to(self.repo / "omp/pi-os-sandbox")
        (self.home / ".tmux.conf").write_text("real")
        (self.home / ".tmux.conf.dotfiles-bak").write_text("older")
        self.assertNotIn("WARN", self.link())
        self.assertEqual((self.home / ".DS_Store").read_text(), "mine")
        self.assertFalse(os.path.lexists(self.home / "pi-os-sandbox"))
        self.assertTrue((self.home / ".agents/AGENTS.md").exists())
        self.assertFalse(os.path.isabs(os.readlink(self.home / ".claude/CLAUDE.md")))
        self.assertTrue((self.home / ".tmux.conf").is_symlink())
        self.assertEqual((self.home / ".tmux.conf.dotfiles-bak").read_text(), "older")
        self.assertEqual((self.home / ".tmux.conf.dotfiles-bak.1").read_text(), "real")
        self.assert_settled()

    def test_link_to_another_place_is_kept(self):
        (self.home / "mine").write_text("mine")
        (self.home / ".tmux.conf").symlink_to("mine")
        self.assertIn("WARN", self.link("tmux"))
        self.assertEqual(os.readlink(self.home / ".tmux.conf"), "mine")

    def test_old_stow_wording(self):
        output = self.run_bash("""printf '%s\\n' \
          '  * existing target is neither a link nor a directory: .tmux.conf' \
          '  * existing target is not owned by stow: .claude/CLAUDE.md' | _stow_conflicts""")
        self.assertEqual(output.split(), [".tmux.conf", ".claude/CLAUDE.md"])

    def test_skills(self):
        self.link()
        skills = self.home / ".claude/skills"
        (skills / "synced").mkdir()
        (skills / "tdd").unlink()
        (skills / "tdd").mkdir()
        (skills / "elsewhere").symlink_to("/nowhere/skill")
        new = self.repo / "agents/.agents/skills/brand-new"
        new.mkdir()
        (new / "SKILL.md").write_text("new")
        shutil.rmtree(self.repo / "agents/.agents/skills/wizard")
        self.link()
        self.assertTrue((skills / "brand-new/SKILL.md").exists())
        self.assertFalse(os.path.lexists(skills / "wizard"))
        self.assertTrue((skills / "synced").is_dir())
        self.assertFalse((skills / "tdd").is_symlink())
        self.assertTrue((skills / "elsewhere").is_symlink())
        self.assert_settled()

    def sync(self, body):
        return self.run_bash(f"sync_block \"$HOME/.zshrc\" '{body}'")

    def test_shell_block(self):
        rc = self.home / ".zshrc"
        rc.write_text("before\n")
        self.sync("old & \\n body")
        rc.write_text(rc.read_text() + "after\n")
        self.sync("new & \\n body")
        expected = f"before\n\n{BEGIN}\nnew & \\n body\n{END}\nafter\n"
        self.assertEqual(rc.read_text(), expected)
        self.assertEqual((self.home / ".zshrc.dotfiles-bak").read_text(), "before\n")
        self.sync("new & \\n body")
        self.assertEqual(rc.read_text(), expected)
        self.assertFalse((self.home / ".zshrc.dotfiles-bak.2").exists())

    def test_damaged_shell_block_is_left_alone(self):
        rc = self.home / ".zshrc"
        for text in (f"{BEGIN}\nmine\n", f"{END}\n{BEGIN}\n", f"mine\n{END}\n"):
            rc.write_text(text)
            self.assertIn("WARN", self.sync("body"))
            self.assertEqual(rc.read_text(), text)


if __name__ == "__main__":
    unittest.main()
