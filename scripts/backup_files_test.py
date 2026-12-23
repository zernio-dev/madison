"""python3 scripts/backup_files_test.py"""
import gzip
import io
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest

sys.dont_write_bytecode = True
from backup_files import ALLOWED, STORE, Refused, check, clean_git_config, pack

LOGIN = "x-access-token:" + "not-a-real-one"


def write(path, text="x", mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as file:
        file.write(text)
    os.chmod(path, mode)


def archive(*members, manifest='{"format": 1, "madison": "0.1.0", "newestMigration": 5, "created": "now"}'):
    """A backup made by hand. A member is a name, or a TarInfo."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        for member in ("manifest.json", "database.dump", f"data/{ALLOWED[0]}", "company", *members):
            info = member if isinstance(member, tarfile.TarInfo) else tarfile.TarInfo(member)
            text = manifest.encode() if info.name == "manifest.json" else b""
            info.size = len(text)
            tar.addfile(info, io.BytesIO(text))
    return out.getvalue()


def link(name, target, kind=tarfile.SYMTYPE):
    info = tarfile.TarInfo(name)
    info.type, info.linkname = kind, target
    return info


class Backup(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.data, self.company = f"{folder.name}/data", f"{folder.name}/company"
        self.notes = []
        write(f"{self.data}/{STORE}/agentd.db", "chats")
        write(f"{self.data}/claude/.claude/projects/chat/one.jsonl", "{}")
        write(f"{self.data}/work/chats/one/CLAUDE.md")
        write(f"{self.company}/madison.yaml", "name: Example")
        write(f"{self.company}/.git/config", "[core]\n\tbare = false\n")

    def pack(self, dump=b"dump"):
        out = io.BytesIO()
        pack(io.BytesIO(dump), out, 5, "0.1.0", self.data, self.company, self.notes.append)
        return out.getvalue()

    def names(self, backup):
        with tarfile.open(fileobj=io.BytesIO(backup)) as tar:
            return tar.getnames()

    def text(self, backup, name):
        with tarfile.open(fileobj=io.BytesIO(backup)) as tar:
            return tar.extractfile(name).read()

    def test_a_backup_is_accepted_and_has_the_data(self):
        backup = self.pack()
        self.assertEqual(check(io.BytesIO(backup), 5, "0.1.0")["madison"], "0.1.0")
        self.assertEqual(self.text(backup, "database.dump"), b"dump")
        self.assertEqual(self.text(backup, f"data/{STORE}/agentd.db"), b"chats")
        self.assertIn("company/.git/config", self.names(backup))
        self.assertIn("data/claude/.claude/projects/chat/one.jsonl", self.names(backup))

    def test_the_images_of_chats_are_in_the_backup_and_restore_with_it(self):
        write(f"{self.data}/{STORE}/chat-images/{'a' * 24}/{'b' * 24}-0.png", "png bytes")
        backup = self.pack()
        self.assertEqual(self.text(backup, f"data/{STORE}/chat-images/{'a' * 24}/{'b' * 24}-0.png"), b"png bytes")
        # `check` reads all of it and refuses a path that a backup never has: this one is allowed.
        check(io.BytesIO(backup), 5, "0.1.0")

    def test_only_the_allowed_paths_of_the_volume(self):
        write(f"{self.data}/{STORE}/google-profile/Cookies")
        write(f"{self.data}/claude/.claude.json")
        write(f"{self.data}/claude/.claude/.credentials.json")
        write(f"{self.data}/agent/notes")
        names = [name for name in self.names(self.pack()) if name.startswith("data/")]
        self.assertTrue(all(any(name.startswith(f"data/{path}") for path in ALLOWED) for name in names), names)

    def test_files_that_hold_keys_are_left_out_and_named(self):
        for path in (".env", "sub/.env.local", ".netrc", ".envrc", ".git/credentials", "knowledge/.credentials.json"):
            write(f"{self.company}/{path}", "secret")
        write(f"{self.company}/.env.example")
        write(f"{self.company}/.env.sample")
        names = self.names(self.pack())
        self.assertEqual(len(self.notes), 6, self.notes)
        self.assertFalse([name for name in names if name.endswith((".env", ".env.local", ".envrc", ".netrc", "credentials", ".credentials.json"))])
        self.assertIn("company/.env.example", names)
        self.assertIn("company/.env.sample", names)

    def test_a_second_name_of_a_file_is_a_file(self):
        write(f"{self.company}/.env", "secret")
        os.link(f"{self.company}/madison.yaml", f"{self.company}/second.yaml")
        backup = self.pack()
        self.assertEqual(self.text(backup, "company/madison.yaml"), self.text(backup, "company/second.yaml"))
        check(io.BytesIO(backup), 5, "0.1.0")

    def test_the_git_config_has_no_login(self):
        write(f"{self.company}/.git/config", f'[remote "origin"]\n\turl = https://{LOGIN}@example.com/a.git\n')
        write(f"{self.company}/.git/refs/heads/config", "a branch")
        backup = self.pack()
        self.assertEqual(self.text(backup, "company/.git/config"), b'[remote "origin"]\n\turl = https://example.com/a.git\n')
        self.assertEqual(self.text(backup, "company/.git/refs/heads/config"), b"a branch")
        self.assertEqual(len(self.notes), 1)

    def test_the_git_log_has_no_login(self):
        write(f"{self.company}/.git/logs/refs/heads/main", f"0 1 Me <me@example.com> 1 +0000\tpull https://{LOGIN}@example.com/a.git: Fast-forward\n")
        self.assertEqual(self.text(self.pack(), "company/.git/logs/refs/heads/main"), b"0 1 Me <me@example.com> 1 +0000\tpull https://example.com/a.git: Fast-forward\n")

    def test_git_settings(self):
        for before, after in (
            ('[http "https://example.com/"]\n\textraheader = AUTHORIZATION: basic abc\n\tproxy = http://a:b@proxy\n', '[http "https://example.com/"]\n\tproxy = http://proxy\n'),
            ("[a]\n\ttoken = one \\\n  two\n\tb = c\n", "[a]\n\tb = c\n"),
            ("[a] token = one\n", "[a]\n"),
            ('[a]\n\tapiKey = one\n\tapi-key = two\n[url "ftp://a:b@example.com/"]\n\tinsteadOf = c:\n', '[a]\n[url "ftp://example.com/"]\n\tinsteadOf = c:\n'),
            ('[credential]\n\thelper = "!f() { echo password=abc; }; f"\n\thelper = store\n', "[credential]\n\thelper = store\n"),
            ("[core]\n\tsshCommand = sshpass -p abc ssh\n\tsshCommand = ssh -i key\n", "[core]\n\tsshCommand = ssh -i key\n"),
            ("[http]\n\tproxy = a:b@proxy:80\n", "[http]\n\tproxy = proxy:80\n"),
            ("[core]\n\taskPass = /bin/ask\n\thooksPath = x\n", "[core]\n\taskPass = /bin/ask\n\thooksPath = x\n"),
            ('[remote "o"]\n\turl = ssh://git@example.com/a\n\turl = git@example.com:a\n', '[remote "o"]\n\turl = ssh://git@example.com/a\n\turl = git@example.com:a\n'),
        ):
            self.assertEqual(clean_git_config(before.encode()).decode(), after)

    def test_odd_files_of_the_agent_do_not_stop_a_backup_or_its_restore(self):
        chat = f"{self.data}/work/chats/one"
        os.mkfifo(f"{chat}/pipe")
        os.symlink("/etc/passwd", f"{chat}/link")
        os.symlink("/data/service", f"{chat}/folder")
        write(f"{chat}/{'long' * 50}/new\nline é")
        write(os.fsdecode(f"{chat}/".encode() + b"not-utf8-\xff"))
        write(f"{chat}/program")
        os.chmod(f"{chat}/program", 0o6755)
        os.chmod(chat, 0o7775)
        backup = self.pack()
        check(io.BytesIO(backup), 5, "0.1.0")
        with tempfile.TemporaryDirectory() as out:
            # As scripts/restore does it.
            subprocess.run(["tar", "-xzpf", "-", "-C", out, "--strip-components=1", "data"], input=backup, check=True)
            restored = f"{out}/work/chats/one"
            self.assertEqual(sorted(os.listdir(restored)), sorted(set(os.listdir(chat)) - {"pipe"}))
            self.assertEqual(os.readlink(f"{restored}/folder"), "/data/service")
            self.assertEqual(os.stat(f"{restored}/program").st_mode & 0o7777, 0o755)
            dump = subprocess.run(["tar", "-xzOf", "-", "database.dump"], input=backup, check=True, capture_output=True).stdout
            self.assertEqual(dump, b"dump")

    def test_huge_files_and_long_paths_of_a_chat_are_left_out(self):
        chat = f"{self.data}/work/chats/one"
        write(f"{chat}/huge")
        os.truncate(f"{chat}/huge", 1 << 40)
        here = os.getcwd()
        self.addCleanup(os.chdir, here)
        os.chdir(chat)
        for _ in range(25):
            os.mkdir("d" * 200)
            os.chdir("d" * 200)
        os.chdir(here)
        backup = self.pack()
        check(io.BytesIO(backup), 5, "0.1.0")
        self.assertEqual(len(self.notes), 2, self.notes)
        self.assertNotIn("data/work/chats/one/huge", self.names(backup))

    def test_no_backup_without_data(self):
        with self.assertRaisesRegex(Refused, "no data"):
            self.pack(dump=b"")
        os.remove(f"{self.data}/{STORE}/agentd.db")
        with self.assertRaisesRegex(Refused, "Start Madison once"):
            self.pack()

    def test_a_damaged_file_is_refused(self):
        backup = self.pack(dump=os.urandom(50_000))
        changed = bytearray(backup)
        changed[len(backup) // 2] ^= 1
        wrong_end = bytearray(backup)
        wrong_end[-6] ^= 1
        for bad in (b"", b"text", backup[:-4], backup[: len(backup) // 2], bytes(changed), bytes(wrong_end), gzip.compress(b"text"), archive(manifest="[]"), archive(manifest="{}")):
            with self.assertRaises(Refused):
                check(io.BytesIO(bad), 5, "0.1.0")

    def test_a_newer_backup_is_refused_and_an_older_one_is_not(self):
        backup = self.pack()
        check(io.BytesIO(backup), 6, "0.10.0")
        with self.assertRaisesRegex(Refused, "newer"):
            check(io.BytesIO(backup), 4, "0.1.0")
        with self.assertRaisesRegex(Refused, "newer"):
            check(io.BytesIO(backup), 5, "0.0.9")
        with self.assertRaisesRegex(Refused, "format"):
            check(io.BytesIO(archive(manifest='{"format": 2}')), 5, "0.1.0")

    def test_paths_that_a_backup_never_has_are_refused(self):
        check(io.BytesIO(archive("company/a")), 5, "0.1.0")
        program = tarfile.TarInfo("company/program")
        program.mode = 0o4755
        chats = "data/work/chats"
        for members in (
            ["/etc/x"], ["company/../x"], ["data/claude/.claude/.credentials.json"], ["data/work/other"], ["other"], ["company/a", "company/a"],
            [link(f"{chats}/a", "/data/service"), f"{chats}/a/x"], [link("company/a", "/etc/passwd", tarfile.LNKTYPE)], [link("company/a", "", tarfile.FIFOTYPE)], [program],
        ):
            with self.assertRaisesRegex(Refused, "never has"):
                check(io.BytesIO(archive(*members)), 5, "0.1.0")


if __name__ == "__main__":
    unittest.main()
