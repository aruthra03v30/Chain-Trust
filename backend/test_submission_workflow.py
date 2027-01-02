import asyncio
import io
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from starlette.datastructures import UploadFile


_test_directory = tempfile.TemporaryDirectory()
os.environ["DATABASE_PATH"] = str(Path(_test_directory.name) / "test.db")
os.environ["UPLOAD_DIR"] = str(Path(_test_directory.name) / "uploads")

import main


class SubmissionWorkflowTests(unittest.TestCase):
    @classmethod
    def tearDownClass(cls):
        main.c.close()
        _test_directory.cleanup()

    def setUp(self):
        with main.conn() as connection:
            connection.execute("DELETE FROM submission_files")
            connection.execute("DELETE FROM project_submissions")
            connection.execute("DELETE FROM projects")
            connection.execute("DELETE FROM users")
            for name, email, role in (
                ("Project owner", "owner@example.test", "client"),
                ("Assigned freelancer", "worker@example.test", "freelancer"),
                ("Other client", "other@example.test", "client"),
                ("Other freelancer", "other-worker@example.test", "freelancer"),
            ):
                connection.execute(
                    """
                    INSERT INTO users (name, email, password, role, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (name, email, "unused", role, main.now())
                )
            connection.execute(
                """
                INSERT INTO projects
                (id, client_id, title, description, budget, status,
                 freelancer_id, created_at)
                VALUES (1, 1, 'Accepted project', 'Project description long enough',
                        1.0, 'in_progress', 2, ?)
                """,
                (main.now(),)
            )

        self.owner = {"id": 1, "role": "client", "wallet_address": None}
        self.freelancer = {
            "id": 2,
            "role": "freelancer",
            "wallet_address": None
        }
        self.other_client = {"id": 3, "role": "client"}
        self.other_freelancer = {"id": 4, "role": "freelancer"}

    def register_escrow(self, arbiter_address=None):
        client_address = "0x" + "1" * 40
        freelancer_address = "0x" + "2" * 40
        arbiter_address = arbiter_address or "0x" + "3" * 40
        main.update_wallet(
            main.WalletUpdate(wallet_address=client_address),
            self.owner
        )
        main.update_wallet(
            main.WalletUpdate(wallet_address=freelancer_address),
            self.freelancer
        )
        self.owner["wallet_address"] = client_address
        self.freelancer["wallet_address"] = freelancer_address

        return main.register_project_escrow(
            1,
            main.EscrowRegistration(
                contract_address="0x" + "4" * 40,
                funding_tx_hash="0x" + "a" * 64,
                amount_wei="1000000000000000",
                freelancer_address=freelancer_address,
                arbiter_address=arbiter_address,
                deadline=int(time.time()) + 3600
            ),
            self.owner
        )

    @staticmethod
    def upload(user, name="delivery.pdf"):
        return asyncio.run(
            main.create_submission(
                pid=1,
                message="Completed the agreed project work.",
                files=[
                    UploadFile(
                        file=io.BytesIO(b"submission contents"),
                        filename=name
                    )
                ],
                u=user
            )
        )

    def test_owner_review_and_freelancer_resubmission(self):
        self.assertIsNone(main.my_submissions(self.freelancer)[0]["status"])
        created = self.upload(self.freelancer)
        submission_id = created["submission_id"]

        with self.assertRaises(HTTPException) as denied_review:
            main.review_submission(
                pid=1,
                submission_id=submission_id,
                review=main.SubmissionReview(status="approved"),
                u=self.other_client
            )
        self.assertEqual(denied_review.exception.status_code, 403)

        revision = main.review_submission(
            pid=1,
            submission_id=submission_id,
            review=main.SubmissionReview(
                status="revision_requested",
                message="Please update the final summary."
            ),
            u=self.owner
        )
        self.assertEqual(revision["status"], "revision_requested")

        resubmitted = self.upload(self.freelancer, "source.py")
        new_submission_id = resubmitted["submission_id"]
        self.assertNotEqual(submission_id, new_submission_id)

        approved = main.review_submission(
            pid=1,
            submission_id=new_submission_id,
            review=main.SubmissionReview(status="approved"),
            u=self.owner
        )
        self.assertEqual(approved["status"], "approved")
        final_status = main.my_submissions(self.freelancer)[0]
        self.assertEqual(final_status["status"], "approved")

    def test_upload_and_file_download_are_limited_to_project_members(self):
        with self.assertRaises(HTTPException) as denied_upload:
            self.upload(self.other_freelancer)
        self.assertEqual(denied_upload.exception.status_code, 403)

        self.upload(self.freelancer)
        submission = main.my_submissions(self.owner)[0]
        stored_file_id = submission["files"][0]["id"]

        with self.assertRaises(HTTPException) as denied_download:
            main.download_submission_file(stored_file_id, self.other_client)
        self.assertEqual(denied_download.exception.status_code, 403)

        allowed_download = main.download_submission_file(
            stored_file_id,
            self.owner
        )
        self.assertEqual(
            Path(allowed_download.path).read_bytes(),
            b"submission contents"
        )

    def test_escrow_registration_is_project_owned_and_wallet_bound(self):
        with self.assertRaises(HTTPException) as denied_registration:
            main.register_project_escrow(
                1,
                main.EscrowRegistration(
                    contract_address="0x" + "4" * 40,
                    funding_tx_hash="0x" + "a" * 64,
                    amount_wei="1000000000000000",
                    freelancer_address="0x" + "2" * 40,
                    arbiter_address="0x" + "3" * 40,
                    deadline=int(time.time()) + 3600
                ),
                self.other_client
            )
        self.assertEqual(denied_registration.exception.status_code, 403)

        result = self.register_escrow()
        self.assertEqual(result["status"], "Funded")
        with main.conn() as connection:
            project = connection.execute(
                "SELECT escrow_address, escrow_funding_tx_hash FROM projects WHERE id=1"
            ).fetchone()
        self.assertEqual(project["escrow_address"], "0x" + "4" * 40)
        self.assertEqual(project["escrow_funding_tx_hash"], "0x" + "a" * 64)

        with self.assertRaises(HTTPException) as duplicate_registration:
            self.register_escrow()
        self.assertEqual(duplicate_registration.exception.status_code, 409)

    @patch("main.fetch_onchain_escrow_status", return_value=(1, "Disputed"))
    def test_freelancer_submissions_sync_escrow_status_from_chain(self, read_status):
        self.register_escrow()

        submission = main.my_submissions(self.freelancer)[0]

        self.assertEqual(submission["escrow_status"], "Disputed")
        self.assertEqual(submission["escrow_status_code"], 1)
        read_status.assert_called_once_with("0x" + "4" * 40)
        with main.conn() as connection:
            stored_status = connection.execute(
                "SELECT escrow_status FROM projects WHERE id=1"
            ).fetchone()["escrow_status"]
        self.assertEqual(stored_status, "Disputed")

    @patch(
        "main.fetch_onchain_escrow_status",
        side_effect=main.EscrowStatusReadError(
            "Unable to read the current Sepolia escrow status."
        )
    )
    def test_status_sync_failure_preserves_data_and_reports_unavailable(
        self,
        _read_status
    ):
        self.register_escrow()

        submission = main.my_submissions(self.freelancer)[0]

        self.assertEqual(submission["escrow_status"], "Funded")
        self.assertIn("escrow_status_sync_error", submission)
        with main.conn() as connection:
            stored_status = connection.execute(
                "SELECT escrow_status FROM projects WHERE id=1"
            ).fetchone()["escrow_status"]
        self.assertEqual(stored_status, "Funded")

    @patch("main.fetch_onchain_escrow_status", return_value=(1, "Disputed"))
    def test_arbiter_disputes_lists_only_live_disputes_for_configured_wallet(
        self,
        read_status
    ):
        self.register_escrow(
            arbiter_address=main.PRECONFIGURED_ARBITER_ADDRESS
        )

        disputes = main.arbiter_disputes()

        self.assertEqual(len(disputes), 1)
        self.assertEqual(disputes[0]["escrow_status"], "Disputed")
        self.assertEqual(disputes[0]["escrow_status_code"], 1)
        read_status.assert_called_once_with("0x" + "4" * 40)
        with main.conn() as connection:
            stored_status = connection.execute(
                "SELECT escrow_status FROM projects WHERE id=1"
            ).fetchone()["escrow_status"]
        self.assertEqual(stored_status, "Disputed")

    def test_release_record_requires_approved_work_and_funded_escrow(self):
        self.register_escrow()
        release = main.EscrowRelease(transaction_hash="0x" + "b" * 64)

        with self.assertRaises(HTTPException) as pending_review:
            main.register_project_escrow_release(1, release, self.owner)
        self.assertEqual(pending_review.exception.status_code, 409)

        with main.conn() as connection:
            connection.execute(
                """
                INSERT INTO project_submissions
                (project_id, freelancer_id, message, status, created_at)
                VALUES (1, 2, 'Completed work', 'approved', ?)
                """,
                (main.now(),)
            )

        result = main.register_project_escrow_release(1, release, self.owner)
        self.assertEqual(result["status"], "Released")

        with main.conn() as connection:
            project = connection.execute(
                """
                SELECT escrow_status, escrow_release_tx_hash
                FROM projects WHERE id=1
                """
            ).fetchone()
        self.assertEqual(project["escrow_status"], "Released")
        self.assertEqual(project["escrow_release_tx_hash"], "0x" + "b" * 64)


if __name__ == "__main__":
    unittest.main()
