"""A hold in any worktree stops runtime work in all of them, and the job variable is checked.

File-system only: no process is launched and no real hold is read.
"""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from scripts import verification_guard
from scripts.verification_guard import (
    assert_runtime_not_blocked, assert_verification_allowed, other_worktree_holds,
)
from scripts.verification_job import live_job

HOLD = 'dist/verification/safety-hold.json'


def repository(base):
    """A main checkout with one linked worktree, laid out as Git records them."""
    main, linked = base / 'main', base / 'linked'
    record = main / '.git/worktrees/linked'
    record.mkdir(parents=True)
    linked.mkdir()
    (linked / '.git').write_text('gitdir: ' + record.as_posix() + '\n', encoding='utf-8')
    (record / 'gitdir').write_text((linked / '.git').as_posix() + '\n', encoding='utf-8')
    (record / 'commondir').write_text('../..\n', encoding='utf-8')
    # A pruned worktree leaves a record that points nowhere.
    stale = main / '.git/worktrees/stale'
    stale.mkdir()
    (stale / 'gitdir').write_text((base / 'gone/.git').as_posix() + '\n', encoding='utf-8')
    return main, linked


def hold(checkout, text):
    path = checkout / HOLD
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')
    return path


class WorktreeHoldTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.main, self.linked = repository(Path(temp.name).resolve())
        # These roots are temporary; the host preflight has its own tests.
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop('STATE_SPACE_HOST_STATE_DIR', None)

    def test_each_checkout_finds_the_others_and_never_itself(self):
        self.assertIn(self.linked / HOLD, other_worktree_holds(self.main))
        self.assertNotIn(self.main / HOLD, other_worktree_holds(self.main))
        self.assertIn(self.main / HOLD, other_worktree_holds(self.linked))
        self.assertNotIn(self.linked / HOLD, other_worktree_holds(self.linked))
        with tempfile.TemporaryDirectory() as plain:
            self.assertEqual(other_worktree_holds(Path(plain)), [])

    def test_no_hold_anywhere_allows_both_checkouts(self):
        for root in (self.main, self.linked):
            assert_runtime_not_blocked(root)
            assert_verification_allowed(root)

    def test_a_hold_in_one_checkout_blocks_the_other_in_both_directions(self):
        for holder, other in ((self.main, self.linked), (self.linked, self.main)):
            for text in ('{"blockRecovery": true}', '{"reason": "freeze"}', '{broken', '[]'):
                path = hold(holder, text)
                before = path.read_bytes()
                with self.subTest(holder=holder.name, text=text):
                    for check in (assert_runtime_not_blocked, assert_verification_allowed):
                        with self.assertRaisesRegex(RuntimeError, 'another checkout'):
                            check(other)
                    self.assertEqual(path.read_bytes(), before)
                path.unlink()

    def test_a_released_hold_elsewhere_does_not_block(self):
        hold(self.linked, json.dumps({'blockRecovery': False}))
        assert_runtime_not_blocked(self.main)
        assert_verification_allowed(self.main)

    def test_a_recovery_permit_here_does_not_override_a_hold_elsewhere(self):
        command = ['python', '-m', 'engine.lint']
        hold(self.main, json.dumps({'blockRecovery': False, 'recoveryPermit': {
            'command': command, 'kind': 'cpu', 'expiresAt': 2 ** 40, 'timeoutSeconds': 60}}))
        hold(self.linked, '{"blockRecovery": true}')
        with self.assertRaisesRegex(RuntimeError, 'another checkout'):
            assert_verification_allowed(self.main, command=command, kind='cpu', timeout=60)
        self.assertIn('recoveryPermit', json.loads((self.main / HOLD).read_text(encoding='utf-8')))


class LiveJobTests(unittest.TestCase):
    def test_an_unset_or_empty_variable_is_never_a_job(self):
        with mock.patch.dict(os.environ):
            os.environ.pop('STATE_SPACE_VERIFICATION_JOB', None)
            self.assertFalse(live_job())
        self.assertFalse(live_job(''))

    @unittest.skipUnless(os.name == 'nt', 'Only Windows containment has a named Job to check')
    def test_a_forged_variable_is_not_a_job_on_windows(self):
        for value in ('forged', 'a' * 32, '0' * 31, 'A' * 32):
            with self.subTest(value=value):
                self.assertFalse(live_job(value))

    def test_guarded_entry_launches_a_supervisor_when_the_claim_is_false(self):
        with mock.patch.object(verification_guard, 'assert_runtime_not_blocked'), \
             mock.patch.object(verification_guard, 'live_job', return_value=False), \
             mock.patch.object(verification_guard.subprocess, 'call', return_value=0) as call, \
             mock.patch.dict(os.environ, {'STATE_SPACE_VERIFICATION_JOB': 'a' * 32}):
            with self.assertRaises(SystemExit):
                verification_guard.guarded_entry('cpu', 60, module='scripts.example')
        self.assertIn('scripts.verification_guard', call.call_args.args[0])
        with mock.patch.object(verification_guard, 'assert_runtime_not_blocked'), \
             mock.patch.object(verification_guard, 'live_job', return_value=True), \
             mock.patch.object(verification_guard.subprocess, 'call') as call:
            verification_guard.guarded_entry('cpu', 60, module='scripts.example')
        call.assert_not_called()
