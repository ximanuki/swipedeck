// Preloaded by bunfig.toml before any unit test or application module.
import "./isolate-data-dir";

// The question gate holds back deliberately bare fixture questions; its own tests switch it on explicitly.
process.env.SWIPEDECK_QUESTION_GATE = "off";
