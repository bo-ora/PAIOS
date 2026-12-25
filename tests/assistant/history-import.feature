Feature: History import
  A bot cannot see what was said before it joined. Old history comes in from a Telegram Desktop export attached to the chat. Definition of Done item 4.

  Scenario: Imports an export attached to the chat

    Given the family chat has no stored messages
    And the file result.json holds
      """json
      {
        "name": "Family",
        "type": "private_group",
        "messages": [
          { "id": 1, "type": "message", "date": "2025-03-01T10:00:00", "from": "Owner", "text": "Rent goes up to 900 in April" },
          { "id": 2, "type": "message", "date": "2025-03-01T10:02:00", "from": "Wife", "text": "Then we cut the food budget to 600" }
        ]
      }
      """
    When the owner attaches result.json in the family chat and pings the bot to import it
    # the messages become memory of that chat
    Then 2 messages are imported into the memory of the family chat
    And each imported message keeps its author and its original date
    And the bot reports: imported 2, skipped 0

  Scenario: Answers from imported history with sources

    Given the export above has been imported into the family chat
    When the owner asks in the family chat "why did we cut the food budget?"
    # the imported messages are cited
    Then the reply cites 2 sources
    And source 1 is Owner's message of 2025-03-01 in the family chat
    And source 2 is Wife's message of 2025-03-01 in the family chat

  Scenario: Importing the same export twice adds nothing

    Given the export above has been imported into the family chat
    When the owner attaches the same result.json and pings the bot to import it
    # no duplicates are stored
    Then 0 messages are imported into the memory of the family chat
    And the bot reports: imported 0, skipped 2

  Scenario: Imports only into the chat it was attached to

    Given the export above has been imported into the family chat
    When the owner asks in the private chat "why did we cut the food budget?"
    # the import is not visible there
    Then memory of the private chat is searched
    And 0 memories are found

  Scenario: Refuses an import from someone who is not the owner
    Importing rewrites what a chat remembers, so only the owner may do it.

    When the wife attaches result.json in the family chat and pings the bot to import it
    # nothing is imported
    Then the bot refuses: import is not permitted for the wife
    And 0 messages are imported into the memory of the family chat

  Scenario: Rejects a file that is not a Telegram export

    When the owner attaches notes.json, which has no messages list, and pings the bot to import it
    # the bot explains and stores nothing
    Then the bot reports: notes.json is not a Telegram Desktop export
    And 0 messages are imported into the memory of the family chat
