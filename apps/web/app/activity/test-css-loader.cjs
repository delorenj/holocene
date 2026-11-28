// Node rendering tests do not process stylesheets; Next and browser QA load the real CSS.
require.extensions[".css"] = () => {};
global.React = require("react");
