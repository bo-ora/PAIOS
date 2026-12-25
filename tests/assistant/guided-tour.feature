Feature: Guided tour
  The owner asks for a tour, and the bot shows what it can do in the family chat, one small step at a time.

  Scenario: Starts from the terminal and speaks first
    The owner should not have to know what to say to begin.

    Given the bot is a member of the family chat
    And the assistant is running
    When the owner starts the tour from the terminal
    # the first step arrives without a ping
    Then the bot sends the tour step on silent remembering to the family chat
    And the step says what to write and what to expect
    And the step says how to skip it and how to end the tour
    And no model is asked

  Scenario: Leads the owner through every ability, one at a time
    Each step waits until the owner has tried the one before it.

    Given the bot is a member of the family chat
    And the tour is at the step on silent remembering in the family chat
    When the owner writes "We agreed to keep the food budget at 600 a month"
    Then the message is stored in the memory of the family chat
    And the bot sends the tour step on answers with sources to the family chat
    When the owner mentions the bot and asks "what is our food budget?"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on sealed memory to the family chat
    When the owner writes "what is our food budget?" in the private chat
    Then the bot sends 1 reply to the private chat
    And the reply does not know the food budget of the family chat
    And the bot sends the tour step on the summary of the day to the family chat
    When the owner mentions the bot and asks "summarize today"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on reminders to the family chat
    When the owner mentions the bot and asks "remind us in 2 minutes to stretch"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on voice messages to the family chat
    When the owner sends a voice message saying "buy rice and lentils"
    Then the transcript is stored in the memory of the family chat
    And the bot sends the tour step on charts to the family chat
    When the owner mentions the bot and asks "chart our food spending"
    Then the bot sends 1 image to the family chat
    And the bot sends the tour step on reports to the family chat
    When the owner mentions the bot and asks "make a report on our food budget as a timeline"
    Then the bot sends 1 file to the family chat
    And the bot sends the closing message of the tour to the family chat
    And the closing message names calendar, email, morning brief, web search, history import, profiles and model choice as needing setup
    And the tour is over

  Scenario: Waits for the owner to do what the step asks
    Other people's talk must not rush the owner past a step.

    Given the bot is a member of the family chat
    And the tour is at the step on answers with sources in the family chat
    When the wife mentions the bot and asks "what is our food budget?"
    Then the bot sends 1 reply to the family chat
    And the tour stays at the step on answers with sources
    When the owner writes "Dinner is at seven"
    Then the bot sends nothing
    And the tour stays at the step on answers with sources

  Scenario: Skips a step and ends when the owner says so

    Given the bot is a member of the family chat
    And the tour is at the step on silent remembering in the family chat
    When the owner sends "/demo next" to the bot in the family chat
    Then the bot sends the tour step on answers with sources to the family chat
    And no model is asked
    When the owner sends "/demo stop" to the bot in the family chat
    Then the bot sends 1 reply to the family chat
    And the reply says the tour is over
    And the tour is over
    When the owner writes "We agreed to keep the food budget at 600 a month"
    Then the message is stored in the memory of the family chat
    And the bot sends nothing

  Scenario: Continues at the same step after a restart

    Given the bot is a member of the family chat
    And the tour is at the step on answers with sources in the family chat
    When the system is restarted
    Then the bot sends nothing
    And the tour stays at the step on answers with sources
    When the owner mentions the bot and asks "what is our food budget?"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on sealed memory to the family chat

  Scenario: Lets only the owner run the tour

    Given the bot is a member of the family chat
    And the tour is at the step on answers with sources in the family chat
    When the wife sends "/demo next" to the bot in the family chat
    Then the reply says only the owner can do that
    And the tour stays at the step on answers with sources
    When the wife sends "/demo stop" to the bot in the family chat
    Then the reply says only the owner can do that
    And the tour stays at the step on answers with sources
    When the wife sends "/demo" to the bot in the family chat
    Then the reply says only the owner can do that
    And the tour stays at the step on answers with sources

  Scenario: Says why it cannot start from the terminal
    A tour that silently does nothing looks like a broken bot.

    Given the assistant is running
    And the owner has added the bot to no group
    When the owner starts the tour from the terminal
    Then the terminal says there is no group to hold the tour in
    And the command fails
    And no tour is started
