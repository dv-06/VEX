using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        var sessionId = "session-" + Guid.NewGuid().ToString("D");
        var marker = "marker-" + Guid.NewGuid().ToString("N")[..24];
        var window = new Window
        {
            Title = "VEX Native Test Fixture",
            Width = 440,
            Height = 160,
            ResizeMode = ResizeMode.NoResize,
            WindowStartupLocation = WindowStartupLocation.CenterScreen,
        };
        AutomationProperties.SetAutomationId(window, "vex.native-fixture.window");

        var session = new TextBlock { Text = sessionId };
        AutomationProperties.SetAutomationId(session, "vex.native-fixture.session");
        AutomationProperties.SetName(session, sessionId);

        var status = new TextBlock();
        AutomationProperties.SetAutomationId(status, "vex.native-fixture.status");
        void SetStatus(string value)
        {
            status.Text = value;
            AutomationProperties.SetName(status, value);
        }
        SetStatus($"Ready · {marker} · 0");

        var button = new Button { Content = "Record test marker" };
        AutomationProperties.SetAutomationId(button, "vex.native-fixture.record-test-marker");
        AutomationProperties.SetName(button, "Record test marker");
        bool recorded = false;
        button.Click += (_, _) =>
        {
            if (recorded) return;
            recorded = true;
            SetStatus($"Recorded · {marker} · 1");
            button.IsEnabled = false;
        };

        var panel = new StackPanel { Margin = new Thickness(20) };
        panel.Children.Add(session);
        panel.Children.Add(status);
        panel.Children.Add(button);
        window.Content = panel;
        new Application().Run(window);
    }
}
