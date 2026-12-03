import copy
import os
import unittest
from unittest.mock import patch

import ahab_render
import project


class ManagedContinuationTest(unittest.TestCase):
    def setUp(self):
        scope = patch.dict(os.environ, {"AHAB_EDITOR_NATIVE_WORKFLOWS": "1"})
        scope.start()
        self.addCleanup(scope.stop)
        self.project = project.new_project("QA")
        self.source, self.item = project.add_clip(self.project, {"action": "A man looks left."})
        self.source["takes"] = [
            {"id": "t-prev", "file": "first.mp4", "frames": 124, "models": {"profile": ahab_render.H3}},
            {"id": "t-new", "file": "chosen.mp4", "subfolder": "h3take_projects/QA/clips", "frames": 124,
             "models": {"profile": "ahab_pi"}},
        ]
        self.source["active"] = "t-prev"
        self.item.update({"in": 16, "out": 62})
        self.anchor = {"file": "anchor.png", "subfolder": "h3take_projects/QA/assets"}
        self.continue_action = "He looks back and starts walking."

    def test_new_link_keeps_source_trim_and_uses_selected_take_at_render(self):
        source_before = copy.deepcopy(self.item)
        clip, current = project.add_linked(self.project, self.item["id"], "extend_after", 5, self.continue_action)
        self.assertEqual(self.item, source_before)
        self.assertEqual(current["start"], project.item_end(source_before))
        self.assertEqual((current["in"], current["out"]), (1, 124))
        self.assertEqual(clip["link"]["anchor"], "frame")
        self.assertEqual(clip["profile"], ahab_render.H3)
        self.source["active"] = "t-new"
        self.item["out"] = 59
        resolved = project.managed_continuation_source(self.project, clip)
        self.assertEqual((resolved["file"], resolved["take"], resolved["frame"]), ("chosen.mp4", "t-new", 58))

        for saved_profile in (ahab_render.H3, "ahab_pi"):
            with self.subTest(profile=saved_profile):
                clip["profile"] = saved_profile
                job, graph = project.plan_render(self.project, "QA", clip["id"], "draft", 42,
                                                 continuation_frame=self.anchor)
                self.assertEqual(job["continuation"], resolved)
                self.assertEqual(job["output_node"], "30")
                self.assertEqual(graph["20"]["inputs"]["length"], 124)
                self.assertEqual(graph["ahab-first-image"]["inputs"]["image"],
                                 "h3take_projects/QA/assets/anchor.png [output]")
                self.assertEqual(graph["26"]["inputs"]["positive"], ["ahab-first-guide", 0])
                self.assertEqual(graph["ahab-first-guide"]["inputs"]["frame_idx"], 0)
                self.assertNotIn("source_video", graph["20"]["inputs"])

    def test_native_receipt_preserves_old_take_and_rebases_playable_trim(self):
        clip, current = project.add_linked(self.project, self.item["id"], "extend_after", 5, self.continue_action)
        old = {"id": "t-old", "file": "older-link.mp4", "frames": 141, "quality": "draft"}
        clip["link"].update(anchor=None, hold=39, handover=9)
        clip["takes"] = [old]
        clip["active"] = old["id"]
        current.update({"in": 35, "out": 90})
        job, _ = project.plan_render(self.project, "QA", clip["id"], "draft", 42, continuation_frame=self.anchor)
        job["id"] = "native-receipt"
        project.add_pending(self.project, job)
        project.finish_render(self.project, job["id"], {"filename": "continued.mp4"},
                              {"poster": "continued.png", "frames": 124})
        new_take = project.active_take(clip)
        self.assertEqual(clip["takes"][0], old)
        self.assertEqual(new_take["continuation"]["frame"], 61)
        self.assertEqual((current["in"], current["out"]), (6, 61))
        project.choose_take(self.project, clip["id"], old["id"])
        self.assertEqual((current["in"], current["out"]), (35, 90))
        project.choose_take(self.project, clip["id"], new_take["id"])
        self.assertEqual((current["in"], current["out"]), (6, 61))
        self.assertFalse(project.is_stale(self.project, clip))
        self.source["active"] = "t-new"
        self.assertTrue(project.is_stale(self.project, clip))

    def test_occurs_only_with_extracted_frame_and_intact_source(self):
        clip, _ = project.add_linked(self.project, self.item["id"], "extend_after", 4.25, self.continue_action)
        with self.assertRaisesRegex(ValueError, "提取尾帧"):
            project.plan_render(self.project, "QA", clip["id"], "draft")
        with self.assertRaisesRegex(ValueError, "向后续接"):
            project.add_linked(self.project, self.item["id"], "extend_before")
        self.project["timeline"].remove(self.item)
        with self.assertRaisesRegex(ValueError, "已从时间线移除"):
            project.plan_render(self.project, "QA", clip["id"], "draft", continuation_frame=self.anchor)


if __name__ == "__main__":
    unittest.main()
