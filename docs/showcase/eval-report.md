# Whiteboard collaborator eval

25 cases, each run live against the real model on a fresh board. A case passes when the turn completed, it did the right kind of thing (checked from its actions and the board), and the vision judge (gpt-6.3-astra) would keep the result.

| | |
|---|---|
| Passed | **25 of 25** |
| Judge score (1 to 5) | **4.9** (form 5.0, layout 4.9, legibility 5.0, faithful 4.9, craft 4.8) |
| First mark on the board, median | **3.1s** |
| Whole turn, median | **8.9s** |
| Tokens per turn, median | 19133 in, 306 out |
| Boards with no automatic layout defect | 25 of 25 |

## By kind of request

| Kind | Passed | Judge | First mark | Whole turn | Output tokens |
|---|---|---|---|---|---|
| Sketches | 4/4 | 4.8 | 3.1s | 15.4s | 635 |
| Diagrams | 4/4 | 4.7 | 3.2s | 12.6s | 494 |
| Tables and lists | 2/2 | 5.0 | 3.1s | 7.0s | 190 |
| Charts and plots | 2/2 | 4.9 | 3.0s | 6.3s | 180 |
| UI screens | 3/3 | 5.0 | 3.0s | 14.5s | 594 |
| Quick questions | 2/2 | 5.0 | 2.9s | 2.9s | 23 |
| Follow-up edits | 3/3 | 5.0 | 1.8s | 4.4s | 141 |
| Your handwriting | 2/2 | 5.0 | 3.6s | 4.1s | 78 |
| Pointing, hand-over, interrupting | 3/3 | 5.0 | 1.9s | 2.3s | 30 |

## Every case

| Case | Asked | Result | Judge | First | Total | Out | Notes |
|---|---|---|---|---|---|---|---|
| sketch-house | draw a house with a garden | pass | 5 4 5 5 4 | 3.0s | 18.4s | 795 | judge: The horizontal ground line runs through the flower bed, creating an unnecessary intersection.; judge: The garden bed outline intersects the lower leaves of the flowers. |
| sketch-bicycle | draw a bicycle | pass | 5 5 5 5 5 | 3.1s | 15.4s | 635 |  |
| sketch-heart | sketch the human heart and label the four chambers | pass | 5 5 5 5 4 | 3.2s | 13.7s | 550 | judge: The upper blood vessels have open, disconnected ends.; judge: Small gaps in the internal dividing lines make the chamber boundaries slightly incomplete. |
| sketch-solar | draw the solar system, sun on the left | pass | 5 5 5 5 4 | 4.0s | 21.2s | 886 | judge: Saturn’s ring has a small gap at its rightmost tip. |
| flow-checkout | user flow for an ecommerce checkout | pass | 5 5 5 5 4 | 3.2s | 13.2s | 505 | judge: The payment retry connector has a slightly awkward diagonal segment where a horizontal line would look cleaner. |
| flow-oauth | how does OAuth login with Google work? show me | pass | 5 5 5 3 5 | 3.3s | 11.7s | 447 | judge: Steps 2 and 3 draw direct arrows between the app server and Google, obscuring the browser's essential role in following redirects and delivering the authorization code.; judge: The sign-in and consent step sits beside Google without showing the user's browser interacting with it. |
| org-chart | org chart for a 10 person startup | pass | 5 5 5 5 5 | 4.6s | 15.6s | 640 |  |
| explain-dns | explain how DNS works | pass | 5 4 5 4 4 | 3.1s | 12.6s | 494 | judge: The resolver has no connecting arrow to the lookup sequence below it.; judge: Arrows between the root, .com and authoritative servers suggest they query one another, whereas the resolver queries each in turn.; judge: Step 3 appears above step 2, making the reading order slightly awkward. |
| table-compare | compare React and Vue | pass | 5 5 5 5 5 | 3.1s | 7.0s | 210 |  |
| list-proscons | pros and cons of remote work | pass | 5 5 5 5 5 | 3.6s | 7.1s | 190 |  |
| chart-bars | bar chart: Q1 120, Q2 180, Q3 90, Q4 240 | pass | 5 5 5 5 5 | 3.0s | 11.5s | 447 |  |
| plot-fn | plot sin(x)/x from -15 to 15 | pass | 5 5 5 5 4 | 3.1s | 6.3s | 180 | judge: The removable discontinuity at (0, 1) is shown as a small gap rather than a clearly marked open circle. |
| ui-analytics | design analytics UI screens | pass | 5 5 5 5 5 | 3.0s | 20.8s | 910 |  |
| ui-login | wireframe a mobile login screen | pass | 5 5 5 5 5 | 3.2s | 8.9s | 306 |  |
| ui-landing | sketch a landing page for a coffee shop | pass | 5 5 5 5 5 | 3.0s | 14.5s | 594 |  |
| qa-prime | is 91 prime? | pass | 5 5 5 5 5 | 2.9s | 2.9s | 23 |  |
| qa-derivative | what's the derivative of x^3 sin(x)? | pass | 5 5 5 5 5 | 3.8s | 4.5s | 93 |  |
| edit-pipeline | draw a pipeline: Build, Test, Release → make Test red and add a Deploy step after Release | pass | 5 5 5 5 5 | 1.7s | 3.2s | 88 |  |
| edit-rename | draw the water cycle → rename precipitation to rain and delete the sun | pass | 5 5 5 5 5 | 2.0s | 4.4s | 141 |  |
| add-beside | draw a cat → now draw a dog next to it | pass | 5 5 5 5 5 | 1.8s | 15.4s | 696 |  |
| ink-triangle | label the corners of my triangle A, B and C | pass | 5 5 5 5 5 | 3.9s | 4.1s | 78 |  |
| ink-smiley | turn my circle into a smiley face | pass | 5 5 5 5 5 | 3.6s | 4.7s | 80 |  |
| collab-your-turn | draw a box that says Client on the left and a box that says Server far to the right → (hands over the marker) | pass | 5 5 5 5 5 | 1.9s | 2.3s | 52 |  |
| collab-point | draw a pipeline: Build, Test, Release → write "ship on Fridays" right here | pass | 5 5 5 5 5 | 1.8s | 1.8s | 30 |  |
| collab-interrupt | draw a detailed city skyline at night → stop, just write "hello" under what you drew | pass | 5 5 5 5 5 | 4.0s | 4.0s | 26 |  |

Judge columns are form, layout, legibility, faithful, craft.
