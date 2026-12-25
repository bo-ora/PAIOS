Feature: Morning brief
  Every morning the owner gets one short text brief in the private chat: calendar, email and plans for the day, and nothing else. Definition of Done item 8.

  Scenario: Sends the brief to the private chat at the set time

    Given the brief time is 07:30
    And the calendar holds "Dentist" today from 09:30 to 10:30
    And the inbox holds 2 unread emails since yesterday's brief
    And the private chat holds the owner's note from yesterday: "tomorrow: renew the car insurance"
    When the time reaches 07:30
    # one brief arrives in the private chat
    Then the bot sends 1 brief to the private chat
    And the brief has a calendar section with 1 event
    And the brief has an email section with 2 emails
    And the brief has a plans section with 1 plan
    And the brief has no other section

  Scenario: Sends the brief nowhere else
    The brief draws on the owner's email and calendar, so it must never land in a shared chat.

    When the time reaches 07:30
    # only the private chat receives it
    Then the bot sends 1 brief to the private chat
    And the bot sends nothing to the family chat

  Scenario: Says when a section is empty

    Given the calendar holds no event today
    And the inbox holds 0 unread emails since yesterday's brief
    When the time reaches 07:30
    # the brief still arrives and says so
    Then the bot sends 1 brief to the private chat
    And the calendar section says there are no events
    And the email section says there is no new email

  Scenario: Sends a partial brief when one source fails
    One broken connector must not cost the owner the whole brief.

    Given the email service is unreachable
    And the calendar holds "Dentist" today from 09:30 to 10:30
    When the time reaches 07:30
    # the brief arrives with the failure named
    Then the bot sends 1 brief to the private chat
    And the brief has a calendar section with 1 event
    And the email section says email could not be read
    And the failure is logged

  Scenario: Sends a missed brief once after a late start

    Given the brief time is 07:30
    And the system is stopped at 07:00
    When the system is started at 08:10
    # today's brief is sent once
    Then the bot sends 1 brief to the private chat
    When the system is restarted at 08:30
    # the brief is not sent again
    Then the bot sends nothing

  Scenario: Lets the owner change the brief time

    When the owner asks in the private chat to send the brief at 06:45
    # the schedule changes and survives a restart
    Then the brief time is 06:45
    And the bot confirms the new time

  Scenario: Summarizes a chat on request
    A summary asked for at any time is an ordinary question, answered from that chat only.

    Given the family chat holds 3 messages from today
    When the wife asks in the family chat "summarize today"
    # the summary covers that chat and cites it
    Then memory of the family chat is searched
    And no other chat's memory is searched
    And the bot sends 1 reply to the family chat
    And the reply cites at least 1 source from the chat
