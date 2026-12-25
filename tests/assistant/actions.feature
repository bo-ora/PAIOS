Feature: Actions
  When pinged, the bot can search the web, put events in the calendar and set reminders. Definition of Done item 7.

  Scenario: Searches the web and shows where the answer came from

    When the owner asks in the family chat "what is the baggage allowance on a regional flight to Lyon?"
    # the answer comes from the web with links
    Then the web search tool is run for the owner
    And the bot sends 1 reply to the family chat
    And the reply cites at least 1 source from the web
    And every web source has a link

  Scenario: Creates a calendar event

    Given the calendar is connected
    And today is 2026-12-24
    When the owner asks in the private chat "add dentist on 12 January at 09:30 for an hour"
    # the event exists and the bot confirms it
    Then the calendar tool is run for the owner
    And an event "Dentist" is created on 2027-01-12 from 09:30 to 10:30
    And the bot confirms the event with its date and time

  Scenario: Asks before creating an event it cannot place
    A guessed date is a wrong appointment.

    When the owner asks in the private chat "add dentist sometime next month"
    # the bot asks for the missing detail and creates nothing
    Then no event is created
    And the bot asks for the day and the time

  Scenario: Sets a reminder and delivers it in the same chat

    Given the time is 2026-12-24 16:00
    When the owner asks in the family chat "remind us at 18:00 to book the hotel"
    # the reminder is scheduled
    Then a reminder "book the hotel" is scheduled for 2026-12-24 18:00 in the family chat
    And the bot confirms the reminder with its time
    When the time reaches 2026-12-24 18:00
    # the reminder arrives where it was set
    Then the bot sends "book the hotel" to the family chat
    And the reminder is marked delivered

  Scenario: Delivers a reminder that came due while the system was off
    A restart must not swallow a reminder.

    Given a reminder "book the hotel" is scheduled for 2026-12-24 18:00 in the family chat
    And the system is stopped at 17:50
    When the system is started at 18:20
    # the missed reminder is delivered late and marked as late
    Then the bot sends "book the hotel" to the family chat
    And the message says the reminder was due at 18:00
    And the reminder is marked delivered

  Scenario: Lists and cancels reminders

    Given a reminder "book the hotel" is scheduled for 2026-12-24 18:00 in the family chat
    When the owner asks in the family chat "what reminders do we have?"
    # the chat's reminders are listed
    Then the reply lists 1 reminder: "book the hotel" at 2026-12-24 18:00
    When the owner asks in the family chat to cancel the hotel reminder
    # it is gone
    Then the reminder "book the hotel" is cancelled
    And 0 reminders are scheduled in the family chat

  Scenario: Reports a failed tool instead of pretending

    Given the calendar service is unreachable
    When the owner asks in the private chat "add dentist on 12 January at 09:30 for an hour"
    # the bot says the event was not created
    Then the calendar tool fails
    And the failure is logged
    And the bot reports that the event was not created
    And no event is created
