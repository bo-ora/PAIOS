Feature: Profiles
  The bot keeps a compact profile of preferences for the owner and his wife, the two trusted people, and for nobody else. A profile is used only where everyone present is trusted. Definition of Done item 6.

  Scenario: Learns a preference of a trusted person

    Given the owner and the wife are configured as trusted people
    When the wife writes in the family chat "I never want a window seat again"
    # her profile is updated
    Then the wife's profile gains: avoids window seats
    And the profile entry keeps its source message

  Scenario: Builds no profile for anyone else
    Other people's messages are remembered as chat history, but nothing is distilled about them.

    Given a guest is a member of the trip chat
    When the guest writes in the trip chat "I never want a window seat again"
    # no profile is touched
    Then the message is stored in the memory of the trip chat
    And no profile is created or updated

  Scenario: Uses profiles where everyone is trusted

    Given the wife's profile holds: avoids window seats
    And the family chat holds only the owner, the wife and the bot
    When the owner asks in the family chat "suggest seats for our flight"
    # the profiles are available to the answer
    Then the owner's profile is read
    And the wife's profile is read

  Scenario: Withholds profiles when a guest is present
    The rule is membership, checked in code: one untrusted member switches profiles off for the whole chat.

    Given the wife's profile holds: avoids window seats
    And the trip chat holds the owner, the wife, a guest and the bot
    When the owner asks in the trip chat "suggest seats for our flight"
    # no profile is read
    Then no profile is read
    And memory of the trip chat is searched

  Scenario: Withholds profiles as soon as a guest joins

    Given the family chat holds only the owner, the wife and the bot
    When a guest joins the family chat
    # the chat stops being trusted
    Then the family chat is no longer a trusted chat
    When the owner asks in the family chat "suggest seats for our flight"
    # no profile is read
    Then no profile is read

  Scenario: Keeps a profile compact

    Given the owner's profile is at its size limit
    When a new preference of the owner is learned
    # the profile is condensed, not grown
    Then the owner's profile stays within its size limit
    And the new preference is kept

  Scenario: Shows a person their own profile

    When the wife asks in the family chat "what do you know about my preferences?"
    # she sees her own profile with its sources
    Then the reply lists the wife's profile entries
    And every entry cites its source message

  Scenario: Forgets a profile entry on request

    Given the wife's profile holds: avoids window seats
    When the wife asks in the family chat to forget that she avoids window seats
    # the entry is removed
    Then the wife's profile loses: avoids window seats
