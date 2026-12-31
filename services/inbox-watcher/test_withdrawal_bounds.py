"""HOLOC-154: an install's V2 withdrawal list holds only what it has not acknowledged, one page at a time."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from withdrawal_authority import Authority, VERSION, _UNACKNOWLEDGED_PAGE

V2 = 'earshot-withdrawal.v2'


class WithdrawalBoundsTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.a = Authority.initialize(Path(tmp.name) / 'private.db')
        self.a.clock = lambda: 100
        self.a.add_route('car', 'car')
        for name in ('one', 'two'):
            self.a.add_enrollment('car', name, 'phone-' + name, credential='credential-' + name)

    def withdrawn(self, count, *, key='summary/%d.ogg', acknowledged_by=None):
        """[count] clips that were published and withdrawn, oldest first. Request ids sort the other way round."""
        ids = [(f'request-{count - n:06d}', f'generation-{n:06d}', key % n) for n in range(count)]
        with sqlite3.connect(self.a.path) as c:
            c.executemany("INSERT INTO generations VALUES (?,'car','summary',?,?,1,'2026-12-31T00:00:00Z',0)",
                          [(generation, name, 'a' * 64) for _, generation, name in ids])
            c.executemany('INSERT INTO withdrawals VALUES (?,?)', [row[:2] for row in ids])
            if acknowledged_by:
                c.executemany("INSERT INTO receipts VALUES ('car',?,?)", [(acknowledged_by, row[0]) for row in ids])
            c.execute('UPDATE routes SET revision=revision+?', (count,))
        c.close()
        return [row[0] for row in ids]

    def raw(self, name='one', version=V2):
        return self.a.snapshot('car', name, 'credential-' + name, installation='phone-' + name, version=version)

    def listed(self, name='one', version=V2):
        return json.loads(self.raw(name, version))['withdrawals']

    def acknowledge(self, entry, name='one'):
        self.a.receipt('credential-' + name, dict(version=VERSION, route_id='car', enrollment_id=name, result='withdrawn', **entry),
                       installation='phone-' + name)

    def test_reply_stays_bounded_after_several_thousand_clips(self):
        self.withdrawn(6000, key='summary/' + 'k' * 490 + '%d.ogg')
        self.assertEqual(len(self.listed()), _UNACKNOWLEDGED_PAGE)
        self.assertLess(len(self.raw()), 256 * 1024)

    def test_acknowledged_history_costs_nothing(self):
        self.withdrawn(6000, acknowledged_by='one')
        self.assertEqual(self.listed(), [])
        self.assertLess(len(self.raw()), 1024)

    def test_an_offline_install_learns_of_every_withdrawal_oldest_first(self):
        expected, learned = self.withdrawn(2 * _UNACKNOWLEDGED_PAGE + 40), []
        while page := self.listed():
            learned += [entry['request_id'] for entry in page]
            for entry in page:
                self.acknowledge(entry)
        self.assertEqual(learned, expected)

    def test_only_the_acknowledging_install_drops_the_entry(self):
        self.withdrawn(3)
        first, *rest = self.listed()
        self.acknowledge(first)
        self.assertEqual(self.listed(), rest)
        self.assertEqual(self.listed('two'), [first, *rest])
        self.assertEqual(len(self.listed(version=VERSION)), 3, 'the V1 wire is unchanged')

    def test_the_list_changes_only_with_the_revision(self):
        self.withdrawn(2)
        entry, before = self.listed()[0], json.loads(self.raw())['revision']
        self.acknowledge(entry)
        after = self.raw()
        self.assertEqual(json.loads(after)['revision'], before + 1)
        self.acknowledge(entry)
        self.assertEqual(self.raw(), after, 'a repeated receipt changes nothing')


if __name__ == '__main__':
    unittest.main()
