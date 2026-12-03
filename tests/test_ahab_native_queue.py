import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from ahab_native_queue import adopt_output, cleanup, stage_graph


class NativeQueueMediaTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.editor_output = root / "editor"
        self.main_output = root / "workbench-output"
        self.main_temp = root / "workbench-temp"
        for directory in (self.editor_output, self.main_output, self.main_temp):
            directory.mkdir()
        self.job = str(uuid4())
        self.stage = f"ahab_editor_jobs/{self.job}"
        self.project = self.editor_output / "h3take_projects" / "QA"
        (self.project / "assets").mkdir(parents=True)
        (self.project / "assets" / "opening.png").write_bytes(b"opening picture")
        (self.project / "assets" / "voice.wav").write_bytes(b"voice sample")
        self.editor_prefix = "h3take_projects/QA/clips/c-qa_t-qa"

    def graph(self):
        image = "h3take_projects/QA/assets/opening.png [output]"
        return {
            "22": {"class_type": "ShortDramaReadImage", "inputs": {"image": image}},
            "23": {"class_type": "ShortDramaReadImage", "inputs": {"image": image}},
            "24": {"class_type": "H3LoadSound",
                   "inputs": {"file": "h3take_projects/QA/assets/voice.wav", "start": 0.0, "seconds": 30.0}},
            "26": {"class_type": "SelfLiftH3Sampler", "inputs": {}},
            "30": {"class_type": "SaveVideo", "inputs": {"filename_prefix": self.editor_prefix}},
        }

    def test_stages_media_once_and_keeps_the_native_output_node(self):
        graph = self.graph()
        staged = stage_graph(graph, self.job, self.editor_output, self.main_temp)
        self.assertEqual(staged["22"]["inputs"]["image"], f"{self.stage}/asset-1.png [temp]")
        self.assertEqual(staged["22"], staged["23"])
        self.assertEqual(staged["30"]["inputs"]["filename_prefix"], f"{self.stage}/result")
        self.assertEqual(staged["24"]["class_type"], "TrimAudioDuration")
        self.assertEqual(staged["24"]["inputs"], {"audio": ["24:bridge-load", 0], "start_index": 0.0, "duration": 30.0})
        self.assertEqual(staged["24:bridge-load"]["inputs"]["audio"], f"{self.stage}/asset-2.wav [temp]")
        self.assertEqual((self.main_temp / self.stage / "asset-1.png").read_bytes(), b"opening picture")
        self.assertEqual(graph["30"]["inputs"]["filename_prefix"], self.editor_prefix)
        self.assertNotIn("24:bridge-load", graph)

    def test_editor_queue_refuses_fast_video_graphs(self):
        graph = self.graph()
        graph["26"] = {"class_type": "pi-Flow Scheduler", "inputs": {}}
        graph["27"] = {"class_type": "DWD Decode", "inputs": {}}
        with self.assertRaisesRegex(ValueError, "二采 MiniMax H3"):
            stage_graph(graph, self.job, self.editor_output, self.main_temp)
        self.assertFalse((self.main_temp / self.stage).exists())

    def test_adopts_a_receipt_and_cleans_only_its_own_files(self):
        stage_graph(self.graph(), self.job, self.editor_output, self.main_temp)
        result = self.main_output / self.stage / "result_00001_.mp4"
        result.parent.mkdir(parents=True)
        result.write_bytes(b"generated video")
        other_job = self.main_temp / "ahab_editor_jobs" / str(uuid4())
        other_job.mkdir()
        other_file = other_job / "asset-1.png"
        other_file.write_bytes(b"another job")
        receipt = {"filename": result.name, "subfolder": self.stage, "type": "output"}
        file = adopt_output(receipt, self.job, self.editor_prefix, self.main_output, self.editor_output)
        self.assertEqual(file, {"filename": "c-qa_t-qa.mp4", "subfolder": "h3take_projects/QA/clips", "type": "output"})
        self.assertEqual((self.project / "clips" / file["filename"]).read_bytes(), b"generated video")
        cleanup(self.job, self.main_temp, self.main_output)
        cleanup(self.job, self.main_temp, self.main_output)
        self.assertFalse((self.main_temp / self.stage).exists())
        self.assertFalse(result.exists())
        self.assertEqual(other_file.read_bytes(), b"another job")

    def test_rejects_outside_assets_and_removes_partial_stage(self):
        graph = self.graph()
        graph["23"]["inputs"]["image"] = "h3take_projects/QA/assets/../../../private.png [output]"
        with self.assertRaises(ValueError):
            stage_graph(graph, self.job, self.editor_output, self.main_temp)
        self.assertFalse((self.main_temp / self.stage).exists())

        private = self.editor_output / "private.png"
        private.write_bytes(b"private")
        (self.project / "assets" / "symlink.png").symlink_to(private)
        graph["23"]["inputs"]["image"] = "h3take_projects/QA/assets/symlink.png [output]"
        with self.assertRaisesRegex(ValueError, "其他目录"):
            stage_graph(graph, self.job, self.editor_output, self.main_temp)
        self.assertFalse((self.main_temp / self.stage).exists())

    def test_rejects_unrelated_history_and_duplicate_stage(self):
        stage_graph(self.graph(), self.job, self.editor_output, self.main_temp)
        with self.assertRaises(FileExistsError):
            stage_graph(self.graph(), self.job, self.editor_output, self.main_temp)
        with self.assertRaisesRegex(ValueError, "不属于此"):
            adopt_output({"filename": "another.mp4", "subfolder": self.stage, "type": "output"},
                         self.job, self.editor_prefix, self.main_output, self.editor_output)
        self.assertEqual((self.main_temp / self.stage / "asset-1.png").read_bytes(), b"opening picture")
        self.assertFalse((self.project / "clips").exists())


if __name__ == "__main__":
    unittest.main()
