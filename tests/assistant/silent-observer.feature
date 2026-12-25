Feature: Silent observer
  The bot lives in a chat, remembers what is said there, and speaks only when someone pings it. Definition of Done item 1.

  Scenario: Stores a message without replying
    Ordinary conversation must never be interrupted by the bot.

    Given the bot is a member of the family chat
    And the owner is a member of the family chat
    When the owner writes "We agreed to keep the food budget at 600 a month"
    # the message is remembered and nothing is said
    Then the message is stored in the memory of the family chat
    And the bot sends nothing

  Scenario: Replies when mentioned

    Given the bot is a member of the family chat
    When the owner mentions the bot and asks "what is our food budget?"
    # the bot answers in the same chat
    Then the question is stored in the memory of the family chat
    And the bot sends 1 reply to the family chat

  Scenario: Replies to a reply to its own message
    Replying to the bot counts as a ping, so a conversation with it flows without repeating the mention.

    Given the bot has sent a message in the family chat
    When the wife replies to that message
    # the bot answers in the same chat
    Then the bot sends 1 reply to the family chat

  Scenario: Answers every message in the private chat
    In the one-to-one chat every message is addressed to the bot.

    Given the private chat holds only the owner and the bot
    When the owner writes "what is planned for today?" without a mention
    # the bot answers
    Then the bot sends 1 reply to the private chat

  Scenario: Stores a voice message as text

    Given the bot is a member of the family chat
    When the wife sends a voice message saying "buy rice and lentils"
    # the transcript is remembered and nothing is said
    Then the voice message is transcribed on this machine
    And the transcript is stored in the memory of the family chat
    And the bot sends nothing

  Scenario: Stays out of a chat the owner did not add it to
    Only the owner decides where the bot listens.

    When a stranger adds the bot to a new group chat
    # the bot leaves without storing anything
    Then the bot leaves the new group chat
    And nothing is stored
