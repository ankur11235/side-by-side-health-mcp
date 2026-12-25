# How evals work, through four real cases

An eval is a question where you already know the right answer. You put it to your program, compare, and count how often it was right. That's the whole idea. The craft is in choosing the questions.

This set has twenty-four of them. Each one is a small made-up story, with the right answer worked out by hand before the connector ever saw it. That order matters. If you copied the answers from the program, you would only be testing that it agrees with itself.

**The first case is a missing day.** On December 18 the Fitbit was worn and counted zero steps. The Apple Watch sent nothing. The right answer is zero for the Fitbit and unknown for the watch. This is where evals earn their place, because a wrong answer here looks perfectly normal. Nobody notices a tidy zero.

**The second case has no right number at all.** Your iPhone was in your pocket and your watch was on your wrist, so both counted the same walk. One count says two thousand one hundred steps, the other says one thousand nine hundred and fifty. Nobody can say how many were real. So the eval doesn't check for a number. It checks for a warning. A good answer is sometimes "don't trust this".

**The third case is about words.** Your Fitbit says your heart rate variability is thirty-eight, and your watch says sixty-two. A rule can check that the two numbers are kept in separate lists. A rule can't check what Claude then writes to you. If it says your true value is probably around fifty, every word is good English and the meaning is wrong. For that you need a second AI as a judge, with a short list of things to look for. And before you trust the judge, you test the judge. We gave it sixteen answers where we already knew the verdict, six good and ten bad.

**The fourth case found a problem.** It gives the connector a full day of heart rate, one reading every ten seconds. That's more than five thousand readings, and the connector's own notes say Google can stop at five thousand without telling you. The connector handled that for steps. For heart rate it didn't, so the hours before ten in the morning disappeared, and the answer never said so. We haven't seen this happen with real heart rate data. But the case shows what would have happened if it did.

So the first score was ninety-two percent, and that was more useful than a hundred would have been. Seven cases failed, and each one pointed at something to fix. We fixed them, ran the cases again, and the score was a hundred. That doesn't mean it's perfect. It means it handles these twenty-four situations.

One last question. How do you know the evals are any good? You break the connector on purpose and see if they notice. We broke a copy in twenty ways. The evals caught seventeen. The connector's own tests caught thirteen. Together they caught nineteen. The one that got past both was removing a line of advice about sleep stages, because no case ever asked for that line.

That's the habit to keep. When something goes wrong in real life, turn it into a case. Then it can't come back without you knowing.
