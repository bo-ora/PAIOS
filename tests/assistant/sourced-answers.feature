Feature: Answers with sources
  An answer about the past points at the messages it came from, so a decision can be traced and trusted. Definition of Done item 3.

  Scenario: Cites the message a decision came from

    Given the family chat holds a message from the wife on 2026-11-02: "Let's fly to Lyon on 14 May"
    When the owner asks in the family chat "when do we fly to Lyon?"
    # the answer carries its source
    Then the bot sends 1 reply to the family chat
    And the reply cites 1 source
    And source 1 is the wife's message of 2026-11-02 in the family chat

  Scenario: Cites every message it used

    Given the family chat holds a message from the owner on 2026-11-03: "Hotel budget is 120 a night"
    And the family chat holds a message from the wife on 2026-11-05: "We stay four nights"
    When the owner asks in the family chat "how much will the hotel cost?"
    # both messages are cited
    Then the bot sends 1 reply to the family chat
    And the reply cites 2 sources
    And source 1 is the owner's message of 2026-11-03 in the family chat
    And source 2 is the wife's message of 2026-11-05 in the family chat

  Scenario: Says so when the chat holds nothing on the question
    An invented answer is worse than no answer.

    Given the family chat holds no message about flights
    When the owner asks in the family chat "when do we fly to Lyon?"
    # the bot reports that nothing was found
    Then the bot sends 1 reply to the family chat
    And the reply cites 0 sources
    And the reply states that the chat holds nothing on this

  Scenario: Marks web results apart from chat memory

    Given the family chat holds a message from the wife on 2026-11-02: "Let's fly to Lyon on 14 May"
    When the owner asks in the family chat "find flights for our Lyon date"
    # chat sources and web sources are listed separately
    Then the reply cites 1 source from the chat
    And the reply cites at least 1 source from the web
    And every web source has a link
